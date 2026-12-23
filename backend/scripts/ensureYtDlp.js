const fs = require('fs/promises')
const fsSync = require('fs')
const path = require('path')

const RELEASE_BASE_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'

function getReleaseAssetName(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'yt-dlp.exe'
  if (platform === 'darwin') return 'yt-dlp_macos'
  if (platform === 'linux') {
    return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
  }
  return null
}

function getManagedYtDlpPath(platform = process.platform, baseDir = path.join(__dirname, '..')) {
  return platform === 'win32'
    ? path.join(baseDir, 'yt-dlp.exe')
    : path.join(baseDir, 'bin', 'yt-dlp')
}

function getDownloadUrl(platform = process.platform, arch = process.arch) {
  const assetName = getReleaseAssetName(platform, arch)
  return assetName ? `${RELEASE_BASE_URL}/${assetName}` : null
}

async function ensureYtDlpBinary({
  arch = process.arch,
  baseDir,
  fetchImpl = global.fetch,
  force = false,
  platform = process.platform,
} = {}) {
  if (!force && process.env.YT_DLP_PATH?.trim()) {
    return process.env.YT_DLP_PATH.trim()
  }

  const targetPath = getManagedYtDlpPath(platform, baseDir)
  if (!force && fsSync.existsSync(targetPath)) {
    if (platform !== 'win32') {
      await fs.chmod(targetPath, 0o755)
    }
    return targetPath
  }

  const downloadUrl = getDownloadUrl(platform, arch)
  if (!downloadUrl) {
    throw new Error(`Unsupported platform for automatic yt-dlp download: ${platform}/${arch}`)
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is not available to download yt-dlp.')
  }

  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const response = await fetchImpl(downloadUrl, { redirect: 'follow' })
  if (!response.ok) {
    throw new Error(`Failed to download yt-dlp (${response.status} ${response.statusText || 'HTTP error'}).`)
  }

  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  try {
    const buffer = Buffer.from(await response.arrayBuffer())
    await fs.writeFile(tmpPath, buffer)
    if (platform !== 'win32') {
      await fs.chmod(tmpPath, 0o755)
    }
    await fs.rename(tmpPath, targetPath)
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {})
    throw error
  }

  return targetPath
}

if (require.main === module) {
  if (process.env.SKIP_YT_DLP_DOWNLOAD === '1') {
    process.exit(0)
  }

  ensureYtDlpBinary()
    .then((binaryPath) => {
      console.log(`[yt-dlp] Binary ready at ${binaryPath}`)
    })
    .catch((error) => {
      console.warn('[yt-dlp] Postinstall download skipped:', error.message)
    })
}

module.exports = {
  ensureYtDlpBinary,
  getDownloadUrl,
  getManagedYtDlpPath,
  getReleaseAssetName,
}
