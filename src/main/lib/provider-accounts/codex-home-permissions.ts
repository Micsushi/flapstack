import { execFile } from "node:child_process"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const applyCodexAcl = `
$ErrorActionPreference = 'Stop'
$path = $env:FLAPSTACK_CODEX_ACL_PATH
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$type = [System.Security.Principal.SecurityIdentifier]
$installer = (New-Object System.Security.Principal.NTAccount('NT SERVICE', 'TrustedInstaller')).Translate($type).Value
$trustedPrincipals = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544', $installer)
$replaceRights = [int][System.Security.AccessControl.FileSystemRights]'WriteAttributes, WriteExtendedAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' -bor 0x50000000
$managedRights = $replaceRights -bor [int][System.Security.AccessControl.FileSystemRights]::Write
function Assert-CodexOwner($acl) {
  if ($acl.GetOwner($type) -ne $sid) { throw 'The Windows Codex path has another owner.' }
}
function Assert-PlainPath($item) {
  if ([System.IO.File]::GetAttributes($item) -band [System.IO.FileAttributes]::ReparsePoint) {
    throw 'The Codex path is a reparse point.'
  }
}
function Assert-SafeParent($directory, $owners, $rights) {
  Assert-PlainPath $directory
  $acl = [System.IO.Directory]::GetAccessControl($directory)
  if ($acl.GetOwner($type).Value -notin $owners) { throw 'The Windows Codex path has another owner.' }
  foreach ($rule in $acl.GetAccessRules($true, $true, $type)) {
    $principal = $rule.IdentityReference.Value
    if ($principal -notin $trustedPrincipals -and
        $rule.AccessControlType -eq 'Allow' -and (([int]$rule.PropagationFlags -band 2) -eq 0) -and
        (([int]$rule.FileSystemRights -band $rights) -ne 0)) {
      throw 'Another Windows principal can modify the Codex home parent.'
    }
  }
}
function Assert-HomeParents($managed) {
  $profile = [System.IO.Directory]::GetParent($managed)
  $ancestors = [System.Collections.Generic.Stack[string]]::new()
  for ($parent = $profile.Parent; $null -ne $parent; $parent = $parent.Parent) {
    $ancestors.Push($parent.FullName)
  }
  foreach ($ancestor in $ancestors) {
    Assert-SafeParent $ancestor $trustedPrincipals $replaceRights
  }
  Assert-SafeParent $profile.FullName @($sid.Value) $managedRights
  Assert-SafeParent $managed @($sid.Value) $managedRights
}
function Protect-CodexDirectory($directory) {
  Assert-PlainPath $directory
  $acl = [System.IO.Directory]::GetAccessControl($directory)
  Assert-CodexOwner $acl
  $acl.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$($sid.Value))", 'Access')
  [System.IO.Directory]::SetAccessControl($directory, $acl)
  $actual = [System.IO.Directory]::GetAccessControl($directory)
  $rules = @($actual.GetAccessRules($true, $true, $type))
  if (!$actual.AreAccessRulesProtected -or $actual.GetOwner($type) -ne $sid -or
      $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
      $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
      [int]$rules[0].InheritanceFlags -ne 3 -or $rules[0].PropagationFlags -ne 'None') {
    throw 'The Codex directory permissions did not validate.'
  }
}
function Assert-PrivateFile($filePath) {
  Assert-PlainPath $filePath
  $file = [System.IO.File]::GetAccessControl($filePath)
  $rules = @($file.GetAccessRules($true, $true, $type))
  Assert-CodexOwner $file
  if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
      $rules[0].AccessControlType -ne 'Allow') {
    throw 'The Codex file permissions did not validate.'
  }
}
if ($env:FLAPSTACK_CODEX_ACL_MODE -eq 'file') {
  $homePath = [System.IO.Path]::GetDirectoryName($path)
  $managed = [System.IO.Path]::GetDirectoryName($homePath)
  Assert-HomeParents $managed
  Assert-SafeParent $homePath @($sid.Value) $managedRights
  Assert-PrivateFile $path
  exit
}
$root = [System.IO.Path]::GetDirectoryName($path)
Assert-HomeParents $root
Protect-CodexDirectory $path
Assert-PrivateFile ([System.IO.Path]::Combine($path, "config.toml"))
`

export async function secureNewCodexHomeDirectory(
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  await runCodexAcl(directory, "home", signal)
}

export async function verifyNewCodexAuthFile(file: string, signal: AbortSignal): Promise<void> {
  await runCodexAcl(file, "file", signal)
}

async function runCodexAcl(
  path: string,
  mode: "home" | "file",
  signal: AbortSignal,
): Promise<void> {
  if (process.platform !== "win32") return
  const windows = process.env.SystemRoot ?? process.env.WINDIR
  if (!windows || !isAbsolute(windows)) throw new Error("Windows system directory is unavailable.")
  const system = join(windows, "System32")
  const shell = join(system, "WindowsPowerShell", "v1.0", "powershell.exe")
  signal.throwIfAborted()
  const pending = execFileAsync(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(applyCodexAcl, "utf16le").toString("base64"),
    ],
    {
      cwd: system,
      env: { SystemRoot: windows, FLAPSTACK_CODEX_ACL_PATH: path, FLAPSTACK_CODEX_ACL_MODE: mode },
      windowsHide: true,
      maxBuffer: 64_000,
      timeout: 15_000,
      signal,
    },
  )
  const closed = new Promise<void>((resolve) => {
    pending.child.once("close", () => resolve())
  })
  try {
    await pending
  } finally {
    await closed
  }
}
