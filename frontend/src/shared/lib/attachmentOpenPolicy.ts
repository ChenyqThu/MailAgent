// 邮件附件里哪些类型不许从应用里直接打开：它们打开就会执行、安装或改系统设置。
// 主进程在这里把关，界面用同一份判断决定要不要给「打开」。

import { LIBRARY_OPEN_BLOCKED_EXTENSIONS } from '@shared/libraryIpcContract'

// 附件来自外部发件人，比资料库多挡脚本、快捷方式、配置描述文件和磁盘映像。
const BLOCKED_EXTENSIONS: ReadonlySet<string> = new Set([
  ...LIBRARY_OPEN_BLOCKED_EXTENSIONS,
  // macOS
  '.mpkg',
  '.tool',
  '.terminal',
  '.workflow',
  '.action',
  '.applescript',
  '.scptd',
  '.prefpane',
  '.mobileconfig',
  '.webloc',
  '.inetloc',
  '.fileloc',
  '.afploc',
  '.iso',
  '.img',
  '.sparseimage',
  '.cdr',
  '.jnlp',
  // 脚本
  '.bash',
  '.zsh',
  '.csh',
  '.ksh',
  '.py',
  '.pyw',
  '.pl',
  '.rb',
  '.php',
  '.js',
  '.jse',
  '.mjs',
  // Windows
  '.bat',
  '.cmd',
  '.com',
  '.pif',
  '.scr',
  '.sct',
  '.cpl',
  '.msi',
  '.msp',
  '.msix',
  '.appx',
  '.application',
  '.vbs',
  '.vbe',
  '.wsf',
  '.wsh',
  '.hta',
  '.ps1',
  '.psm1',
  '.reg',
  '.lnk',
  '.scf',
  '.settingcontent-ms',
  '.xll',
  '.vhd',
  '.vhdx',
  '.rdp',
  '.url',
  '.chm'
])

export function isAttachmentOpenBlocked(filename: string): boolean {
  // Windows 会忽略末尾的点和空格：`a.exe.` 打开的就是 `a.exe`。
  const name = filename.replace(/[. ]+$/, '').toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot !== -1 && BLOCKED_EXTENSIONS.has(name.slice(dot))
}
