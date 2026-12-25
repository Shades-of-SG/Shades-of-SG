const { EventEmitter } = require('events');

const mockSpawn = jest.fn();
jest.mock('child_process', () => ({ spawn: mockSpawn }));

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
    DEFAULT_MAX_YOUTUBE_DURATION_SECS,
    buildYoutubeMatchFilter,
    createYtDlpFailure,
    extractAudioFromYouTube,
    findExtractedFile,
    getAudioExtractionConfigStatus,
    getCookieArgs,
    getMaxYoutubeDurationSecs,
    getYouTubeMetadata,
    getYoutubeVideoId,
    resolveYtDlpCommand,
    runYtDlp,
    validateYoutubeUrl,
} = require('../services/audioExtractionService');
const { ensureYtDlpBinary, getManagedYtDlpPath, getReleaseAssetName } = require('../scripts/ensureYtDlp');

function mockProcess() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    mockSpawn.mockReturnValue(child);
    return child;
}

describe('YouTube extraction configuration', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        process.env = { ...originalEnv };
        mockSpawn.mockReset();
        jest.restoreAllMocks();
    });

    test('writes base64 cookies to a temporary file and uses them for metadata', async () => {
        process.env.YT_DLP_REMOTE_COMPONENT = 'ejs:github';
        process.env.YOUTUBE_COOKIES_BASE64 = Buffer.from('# Netscape HTTP Cookie File\n.youtube.com\tTRUE').toString('base64');
        const child = mockProcess();

        const resultPromise = getYouTubeMetadata('https://www.youtube.com/watch?v=abcdefghijk');
        child.stdout.emit('data', Buffer.from(JSON.stringify({ duration: 12.4, id: 'abcdefghijk', title: 'Test song' })));
        child.emit('close', 0);

        await expect(resultPromise).resolves.toEqual({ durationSecs: 12, title: 'Test song', videoId: 'abcdefghijk' });
        const cookieArgs = getCookieArgs();
        expect(cookieArgs[0]).toBe('--cookies');
        expect(fs.readFileSync(cookieArgs[1], 'utf8')).toContain('# Netscape HTTP Cookie File');
        expect(mockSpawn).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining([
            '--js-runtimes', 'node', '--remote-components', 'ejs:github', '--cookies', cookieArgs[1],
        ]), { windowsHide: true });
    });

    test('uses the Node runtime and cookies for audio download commands', async () => {
        process.env.YOUTUBE_COOKIES_BASE64 = Buffer.from('# Netscape HTTP Cookie File').toString('base64');
        const child = mockProcess();
        const resultPromise = runYtDlp(['--no-progress', 'https://www.youtube.com/watch?v=abcdefghijk']);
        child.emit('close', 0);

        await expect(resultPromise).resolves.toBeUndefined();
        expect(mockSpawn).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining([
            '--js-runtimes', 'node', '--cookies', expect.stringMatching(/cookies\.txt$/),
        ]), { windowsHide: true });
    });

    test('turns the YouTube bot challenge into a safe actionable error', async () => {
        const child = mockProcess();
        const resultPromise = getYouTubeMetadata('https://www.youtube.com/watch?v=abcdefghijk');
        child.stderr.emit('data', Buffer.from("ERROR: Sign in to confirm you're not a bot. Use --cookies for the authentication."));
        child.emit('close', 1);

        await expect(resultPromise).rejects.toMatchObject({
            message: 'YouTube blocked audio extraction from this server. Configure fresh YouTube cookies on the backend, then retry, or upload the audio file instead.',
            status: 502,
        });
    });

    test('prefers YT_DLP_PATH override and falls back cleanly when unset', () => {
        process.env.YT_DLP_PATH = '/custom/bin/yt-dlp';
        expect(resolveYtDlpCommand()).toBe('/custom/bin/yt-dlp');

        delete process.env.YT_DLP_PATH;
        const resolved = resolveYtDlpCommand();
        const managed = getManagedYtDlpPath();
        expect([managed, 'yt-dlp']).toContain(resolved);
    });

    test('selects the right release asset and managed binary path per platform', () => {
        expect(getReleaseAssetName('linux', 'x64')).toBe('yt-dlp_linux');
        expect(getReleaseAssetName('linux', 'arm64')).toBe('yt-dlp_linux_aarch64');
        expect(getReleaseAssetName('darwin', 'arm64')).toBe('yt-dlp_macos');
        expect(getReleaseAssetName('win32', 'x64')).toBe('yt-dlp.exe');
        expect(getManagedYtDlpPath('linux', '/app/backend')).toBe(path.join('/app/backend', 'bin', 'yt-dlp'));
        expect(getManagedYtDlpPath('win32', '/app/backend')).toBe(path.join('/app/backend', 'yt-dlp.exe'));
    });

    test('downloads yt-dlp binary once into managed path and reuses it on subsequent calls', async () => {
        delete process.env.YT_DLP_PATH;
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-dlp-test-'));
        const fetchImpl = jest.fn().mockResolvedValue({
            arrayBuffer: async () => Buffer.from('fake-yt-dlp-binary'),
            ok: true,
        });

        try {
            const firstPath = await ensureYtDlpBinary({
                arch: 'x64',
                baseDir: tempDir,
                fetchImpl,
                platform: 'linux',
            });
            const secondPath = await ensureYtDlpBinary({
                arch: 'x64',
                baseDir: tempDir,
                fetchImpl,
                platform: 'linux',
            });

            const expectedPath = path.join(tempDir, 'bin', 'yt-dlp');
            expect(firstPath).toBe(expectedPath);
            expect(secondPath).toBe(expectedPath);
            expect(fetchImpl).toHaveBeenCalledTimes(1);
            expect(fetchImpl.mock.calls[0][0]).toContain('yt-dlp_linux');
            expect(fs.readFileSync(expectedPath, 'utf8')).toBe('fake-yt-dlp-binary');
        } finally {
            fs.rmSync(tempDir, { force: true, recursive: true });
        }
    });

    test('copies an existing cookies.txt file to writable temp path with BOM and CRLF normalized', () => {
        delete process.env.YOUTUBE_COOKIES_BASE64;
        const renderSecretPath = '/etc/secrets/cookies.txt';
        const expectedTempPath = path.join(os.tmpdir(), 'cookies.txt');

        const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p) => p === renderSecretPath);
        const readSpy = jest.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
            if (p === renderSecretPath && enc === 'utf8') {
                return '\uFEFF# Netscape HTTP Cookie File\r\n.youtube.com\tTRUE\r\n';
            }
            return '';
        });
        const writeSpy = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});

        const args = getCookieArgs();

        expect(existsSpy).toHaveBeenCalledWith(renderSecretPath);
        expect(readSpy).toHaveBeenCalledWith(renderSecretPath, 'utf8');
        expect(writeSpy).toHaveBeenCalledWith(
            expectedTempPath,
            '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\n',
            { encoding: 'utf8', mode: 0o600 }
        );
        expect(args).toEqual(['--cookies', expectedTempPath]);
    });

    test('does not misreport non-cookie ERROR lines when WARNING mentions cookies.txt', () => {
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const stderr = [
            'WARNING: [youtube] Could not update /etc/secrets/cookies.txt',
            'ERROR: [youtube] abcdefghijk: Video unavailable in /tmp/cache',
        ].join('\n');

        const failure = createYtDlpFailure(stderr, 'fallback');
        expect(failure.status).toBe(502);
        expect(failure.message).toBe('YouTube audio extraction failed: ERROR: [youtube] abcdefghijk: Video unavailable in <path>');
        expect(failure.message).not.toMatch(/session has expired/i);

        const readOnly = createYtDlpFailure('OSError: [Errno 30] Read-only file system: \'/etc/secrets/cookies.txt\'', 'fallback');
        expect(readOnly.message).toMatch(/read-only filesystem/i);

        const expired = createYtDlpFailure('ERROR: [youtube] Provided cookies are no longer valid', 'fallback');
        expect(expired.message).toBe('The configured YouTube session has expired or is invalid. Refresh the backend YouTube cookies, then retry.');
        errSpy.mockRestore();
    });

    test('extractAudioFromYouTube accepts music/m/shorts URLs in a single pass and ignores .info.json', async () => {
        const cases = [
            'https://music.youtube.com/watch?v=IcrbM1l_BoI',
            'https://m.youtube.com/watch?v=IcrbM1l_BoI',
            'https://www.youtube.com/shorts/IcrbM1l_BoI',
        ];

        for (const youtubeUrl of cases) {
            expect(getYoutubeVideoId(youtubeUrl)).toBe('IcrbM1l_BoI');
            const child = mockProcess();
            mockSpawn.mockImplementationOnce((_cmd, args) => {
                const outputIdx = args.indexOf('-o');
                const outputTemplate = args[outputIdx + 1];
                const infoPath = outputTemplate.replace('.%(ext)s', '.info.json');
                const audioPath = outputTemplate.replace('.%(ext)s', '.m4a');
                fs.writeFileSync(infoPath, JSON.stringify({ id: 'IcrbM1l_BoI', title: 'Clarity', duration: 271.4 }));
                fs.writeFileSync(audioPath, Buffer.from('fake-audio-bytes'));
                process.nextTick(() => child.emit('close', 0));
                return child;
            });

            const result = await extractAudioFromYouTube(youtubeUrl);
            try {
                expect(mockSpawn).toHaveBeenCalledTimes(1);
                const spawnArgs = mockSpawn.mock.calls[0][1];
                expect(spawnArgs).toContain('--write-info-json');
                const filterIdx = spawnArgs.indexOf('--match-filters');
                expect(filterIdx).toBeGreaterThan(-1);
                expect(spawnArgs[filterIdx + 1]).toBe(buildYoutubeMatchFilter(480));
                expect(spawnArgs[filterIdx + 1]).toContain('!is_live');
                expect(spawnArgs[filterIdx + 1]).toContain('live_status!=?is_live');
                expect(spawnArgs[filterIdx + 1]).toContain('live_status!=?is_upcoming');
                expect(spawnArgs[filterIdx + 1]).toContain('duration>0');
                expect(spawnArgs[filterIdx + 1]).toContain('duration<=480');
                expect(result.fileName).toMatch(/\.m4a$/);
                expect(result.durationSecs).toBe(271);
                expect(result.title).toBe('Clarity');
                expect(result.videoId).toBe('IcrbM1l_BoI');
                expect(fs.existsSync(result.filePath.replace(/\.m4a$/, '.info.json'))).toBe(false);
                const located = await findExtractedFile(result.fileName.replace(/\.m4a$/, ''));
                expect(located).toBe(result.filePath);
            } finally {
                await result.cleanup();
                mockSpawn.mockReset();
            }
        }
    });

    test('resolves max duration secs from env with safe fallback and exposes it in config status', () => {
        delete process.env.MAX_YOUTUBE_DURATION_SECS;
        expect(DEFAULT_MAX_YOUTUBE_DURATION_SECS).toBe(480);
        expect(getMaxYoutubeDurationSecs()).toBe(480);
        expect(getAudioExtractionConfigStatus().maxDurationSecs).toBe(480);

        process.env.MAX_YOUTUBE_DURATION_SECS = '600';
        expect(getMaxYoutubeDurationSecs()).toBe(600);
        expect(getAudioExtractionConfigStatus().maxDurationSecs).toBe(600);

        for (const invalid of ['abc', '-5', '0']) {
            process.env.MAX_YOUTUBE_DURATION_SECS = invalid;
            expect(getMaxYoutubeDurationSecs()).toBe(480);
        }
    });

    test('rejects playlist-only URLs while allowing single videos with a list query param', () => {
        expect(() => validateYoutubeUrl('https://www.youtube.com/playlist?list=PL123456')).toThrow(/playlists are not supported/i);
        try {
            validateYoutubeUrl('https://www.youtube.com/playlist?list=PL123456');
        } catch (err) {
            expect(err.status).toBe(400);
            expect(err.statusCode).toBe(400);
        }

        expect(() => validateYoutubeUrl('https://www.youtube.com/watch?v=IcrbM1l_BoI&list=PL123')).not.toThrow();
    });

    test('allows short completed live performance VODs (was_live) in a single pass', async () => {
        const child = mockProcess();
        mockSpawn.mockImplementationOnce((_cmd, args) => {
            const outputTemplate = args[args.indexOf('-o') + 1];
            const infoPath = outputTemplate.replace('.%(ext)s', '.info.json');
            const audioPath = outputTemplate.replace('.%(ext)s', '.m4a');
            fs.writeFileSync(infoPath, JSON.stringify({
                id: 'IcrbM1l_BoI',
                title: 'Live Acoustic Set',
                duration: 240,
                is_live: false,
                live_status: 'was_live',
            }));
            fs.writeFileSync(audioPath, Buffer.from('fake-audio-bytes'));
            process.nextTick(() => child.emit('close', 0));
            return child;
        });

        const result = await extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI');
        try {
            expect(mockSpawn).toHaveBeenCalledTimes(1);
            expect(result.durationSecs).toBe(240);
            expect(result.title).toBe('Live Acoustic Set');
        } finally {
            await result.cleanup();
        }
    });

    test('rejects over-limit videos skipped by match-filters with formatted duration and no audio file', async () => {
        const firstChild = new EventEmitter();
        firstChild.stdout = new EventEmitter();
        firstChild.stderr = new EventEmitter();

        const inspectChild = new EventEmitter();
        inspectChild.stdout = new EventEmitter();
        inspectChild.stderr = new EventEmitter();

        mockSpawn
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    firstChild.stdout.emit('data', Buffer.from('[download] Two Hour Mix does not pass filter (!is_live & duration<=480), skipping ..\n'));
                    firstChild.emit('close', 0);
                });
                return firstChild;
            })
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    inspectChild.stdout.emit('data', Buffer.from(JSON.stringify({
                        id: 'IcrbM1l_BoI',
                        title: 'Two Hour Mix',
                        duration: 7200,
                        is_live: false,
                        live_status: 'not_live',
                    })));
                    inspectChild.emit('close', 0);
                });
                return inspectChild;
            });

        await expect(extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI')).rejects.toMatchObject({
            code: 'YOUTUBE_DURATION_EXCEEDED',
            status: 400,
            statusCode: 400,
            message: expect.stringMatching(/2:00:00.*8-minute limit/i),
        });
        expect(mockSpawn).toHaveBeenCalledTimes(2);
    });

    test('rejects active livestreams and upcoming premieres skipped by match-filters', async () => {
        const cases = [
            { id: 'IcrbM1l_BoI', title: 'Live Now', is_live: true, live_status: 'is_live', duration: null },
            { id: 'IcrbM1l_BoI', title: 'Premiere Soon', is_live: false, live_status: 'is_upcoming', duration: 240 },
        ];

        for (const payload of cases) {
            const firstChild = new EventEmitter();
            firstChild.stdout = new EventEmitter();
            firstChild.stderr = new EventEmitter();

            const inspectChild = new EventEmitter();
            inspectChild.stdout = new EventEmitter();
            inspectChild.stderr = new EventEmitter();

            mockSpawn
                .mockImplementationOnce(() => {
                    process.nextTick(() => {
                        firstChild.stdout.emit('data', Buffer.from('[download] Video does not pass filter, skipping ..\n'));
                        firstChild.emit('close', 0);
                    });
                    return firstChild;
                })
                .mockImplementationOnce(() => {
                    process.nextTick(() => {
                        inspectChild.stdout.emit('data', Buffer.from(JSON.stringify(payload)));
                        inspectChild.emit('close', 0);
                    });
                    return inspectChild;
                });

            await expect(extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI')).rejects.toMatchObject({
                code: 'YOUTUBE_LIVE_UNSUPPORTED',
                status: 400,
                statusCode: 400,
                message: expect.stringMatching(/livestreams and upcoming premieres are not supported/i),
            });
            mockSpawn.mockReset();
        }
    });

    test('falls back to a clean 400 error when match-filters rejects and metadata inspection fails', async () => {
        const firstChild = new EventEmitter();
        firstChild.stdout = new EventEmitter();
        firstChild.stderr = new EventEmitter();

        const inspectChild = new EventEmitter();
        inspectChild.stdout = new EventEmitter();
        inspectChild.stderr = new EventEmitter();

        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        mockSpawn
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    firstChild.stdout.emit('data', Buffer.from('[download] Video does not pass filter, skipping ..\n'));
                    firstChild.emit('close', 0);
                });
                return firstChild;
            })
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    inspectChild.stderr.emit('data', Buffer.from('ERROR: unable to inspect'));
                    inspectChild.emit('close', 1);
                });
                return inspectChild;
            });

        await expect(extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI')).rejects.toMatchObject({
            code: 'YOUTUBE_FILTER_REJECTED',
            status: 400,
            statusCode: 400,
            message: expect.stringMatching(/standard \(non-live\) YouTube videos up to 8 minutes/i),
        });
        errSpy.mockRestore();
    });

    test('cleans up extracted audio file and throws 400 if info.json reports over-limit duration or live status', async () => {
        const cases = [
            { id: 'IcrbM1l_BoI', title: 'Too Long', duration: 600, is_live: false, live_status: 'not_live' },
            { id: 'IcrbM1l_BoI', title: 'Live Stream', duration: 120, is_live: true, live_status: 'is_live' },
        ];

        for (const info of cases) {
            let writtenAudioPath = null;
            const child = mockProcess();
            mockSpawn.mockImplementationOnce((_cmd, args) => {
                const outputTemplate = args[args.indexOf('-o') + 1];
                const infoPath = outputTemplate.replace('.%(ext)s', '.info.json');
                writtenAudioPath = outputTemplate.replace('.%(ext)s', '.m4a');
                fs.writeFileSync(infoPath, JSON.stringify(info));
                fs.writeFileSync(writtenAudioPath, Buffer.from('fake-audio-bytes'));
                process.nextTick(() => child.emit('close', 0));
                return child;
            });

            await expect(extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI')).rejects.toMatchObject({
                status: 400,
                statusCode: 400,
            });
            expect(writtenAudioPath).toBeTruthy();
            expect(fs.existsSync(writtenAudioPath)).toBe(false);
            mockSpawn.mockReset();
        }
    });

    test('throws 413 when yt-dlp skips download due to max-filesize', async () => {
        const child = mockProcess();
        mockSpawn.mockImplementationOnce(() => {
            process.nextTick(() => {
                child.stdout.emit('data', Buffer.from('[download] File is larger than max-filesize (25165824 bytes). Aborting.\n'));
                child.emit('close', 0);
            });
            return child;
        });

        await expect(extractAudioFromYouTube('https://www.youtube.com/watch?v=IcrbM1l_BoI')).rejects.toMatchObject({
            status: 413,
            statusCode: 413,
            message: 'Extracted YouTube audio is too large for AI transcription.',
        });
    });

    test('reports cookie health diagnostics and proxy status without exposing cookie values', () => {
        const netscapeCookies = [
            '# Netscape HTTP Cookie File',
            '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tVISITOR_INFO1_LIVE\tsecret-visitor-value',
            '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\t__Secure-3PSID\tsecret-auth-value',
        ].join('\n');
        process.env.YOUTUBE_COOKIES_BASE64 = Buffer.from(netscapeCookies).toString('base64');
        process.env.YT_DLP_PROXY = 'http://proxyuser:proxypass@proxy.example.com:8080';

        const existsSpy = jest.spyOn(fs, 'existsSync').mockReturnValue(false);
        const status = getAudioExtractionConfigStatus();

        expect(existsSpy).toHaveBeenCalled();
        expect(status).toMatchObject({
            cookiesConfigured: true,
            cookieSource: 'env-base64',
            cookieCount: 2,
            hasYoutubeAuthCookies: true,
            proxyConfigured: true,
        });
        expect(JSON.stringify(status)).not.toContain('secret-visitor-value');
        expect(JSON.stringify(status)).not.toContain('secret-auth-value');
        expect(JSON.stringify(status)).not.toContain('proxypass');
    });

    test('passes YT_DLP_PROXY via --proxy and redacts proxy credentials in failure messages and logs', async () => {
        process.env.YT_DLP_PROXY = 'http://proxyuser:supersecret@proxy.example.com:8080';
        const child = mockProcess();
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const resultPromise = runYtDlp(['--no-progress', 'https://www.youtube.com/watch?v=abcdefghijk']);
        child.emit('close', 0);

        await expect(resultPromise).resolves.toBeUndefined();
        expect(mockSpawn).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining([
            '--proxy', 'http://proxyuser:supersecret@proxy.example.com:8080',
        ]), { windowsHide: true });

        const failure = createYtDlpFailure(
            'ERROR: ProxyError: Unable to connect to http://proxyuser:supersecret@proxy.example.com:8080',
            'fallback'
        );
        expect(failure.message).toContain('http://<redacted>@proxy.example.com:8080');
        expect(failure.message).not.toContain('supersecret');
        expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('http://<redacted>@proxy.example.com:8080'));
        expect(errSpy).not.toHaveBeenCalledWith(expect.stringContaining('supersecret'));
        errSpy.mockRestore();
    });

    test('retries once without cookies using fallback player clients when primary hits a bot challenge and succeeds', async () => {
        process.env.YOUTUBE_COOKIES_BASE64 = Buffer.from(
            '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tval\n'
        ).toString('base64');
        delete process.env.YT_DLP_FALLBACK_CLIENTS;
        delete process.env.YT_DLP_DISABLE_CLIENT_FALLBACK;

        const firstChild = new EventEmitter();
        firstChild.stdout = new EventEmitter();
        firstChild.stderr = new EventEmitter();

        const secondChild = new EventEmitter();
        secondChild.stdout = new EventEmitter();
        secondChild.stderr = new EventEmitter();

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        mockSpawn
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    firstChild.stderr.emit('data', Buffer.from("ERROR: Sign in to confirm you're not a bot. Use --cookies for the authentication."));
                    firstChild.emit('close', 1);
                });
                return firstChild;
            })
            .mockImplementationOnce((_cmd, args) => {
                const outputTemplate = args[args.indexOf('-o') + 1];
                const infoPath = outputTemplate.replace('.%(ext)s', '.info.json');
                const audioPath = outputTemplate.replace('.%(ext)s', '.m4a');
                fs.writeFileSync(infoPath, JSON.stringify({ id: 'rG-Fs7de_9o', title: 'Bad Apple', duration: 220 }));
                fs.writeFileSync(audioPath, Buffer.from('fake-audio-bytes'));
                process.nextTick(() => secondChild.emit('close', 0));
                return secondChild;
            });

        const result = await extractAudioFromYouTube('https://youtu.be/rG-Fs7de_9o');
        try {
            expect(mockSpawn).toHaveBeenCalledTimes(2);
            const firstArgs = mockSpawn.mock.calls[0][1];
            const secondArgs = mockSpawn.mock.calls[1][1];
            expect(firstArgs).toContain('--cookies');
            expect(secondArgs).not.toContain('--cookies');
            expect(secondArgs).toContain('--extractor-args');
            expect(secondArgs).toContain('youtube:player_client=android_vr,tv');
            expect(result.durationSecs).toBe(220);
            expect(result.title).toBe('Bad Apple');
        } finally {
            await result.cleanup();
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    test('throws the original actionable bot-check error when the cookieless fallback retry also fails', async () => {
        process.env.YOUTUBE_COOKIES_BASE64 = Buffer.from(
            '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tval\n'
        ).toString('base64');

        const firstChild = new EventEmitter();
        firstChild.stdout = new EventEmitter();
        firstChild.stderr = new EventEmitter();

        const secondChild = new EventEmitter();
        secondChild.stdout = new EventEmitter();
        secondChild.stderr = new EventEmitter();

        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        mockSpawn
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    firstChild.stderr.emit('data', Buffer.from("ERROR: Sign in to confirm you're not a bot. Use --cookies for the authentication."));
                    firstChild.emit('close', 1);
                });
                return firstChild;
            })
            .mockImplementationOnce(() => {
                process.nextTick(() => {
                    secondChild.stderr.emit('data', Buffer.from('ERROR: [youtube] rG-Fs7de_9o: Video unavailable'));
                    secondChild.emit('close', 1);
                });
                return secondChild;
            });

        await expect(extractAudioFromYouTube('https://youtu.be/rG-Fs7de_9o')).rejects.toMatchObject({
            status: 502,
            message: 'YouTube blocked audio extraction from this server. Configure fresh YouTube cookies on the backend, then retry, or upload the audio file instead.',
        });
        expect(mockSpawn).toHaveBeenCalledTimes(2);
        warnSpy.mockRestore();
        errSpy.mockRestore();
    });
});
