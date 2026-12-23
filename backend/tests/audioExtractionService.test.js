const { EventEmitter } = require('events');

const mockSpawn = jest.fn();
jest.mock('child_process', () => ({ spawn: mockSpawn }));

const fs = require('fs');
const os = require('os');
const path = require('path');

const { getCookieArgs, getYouTubeMetadata, resolveYtDlpCommand, runYtDlp } = require('../services/audioExtractionService');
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
});
