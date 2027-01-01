# Keep the one-build signing key in the hosted runner's personal certificate store.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Create', 'Sign', 'Verify', 'Remove')][string]$Action,
    [string]$Certificate,
    [string]$File
)
$ErrorActionPreference = 'Stop'
$subject = 'CN=ZeroWall Science'
$store = 'Cert:\CurrentUser\My'
if ($Action -eq 'Create') {
    $options = @{
        Type = 'CodeSigningCert'
        Subject = $subject
        FriendlyName = 'ZeroWall Science'
        CertStoreLocation = $store
        Provider = 'Microsoft Software Key Storage Provider'
        KeyExportPolicy = 'NonExportable'
        KeyAlgorithm = 'RSA'
        KeyLength = 3072
        HashAlgorithm = 'SHA256'
        NotAfter = (Get-Date).AddYears(1)
    }
    $cert = New-SelfSignedCertificate @options
    [Console]::WriteLine([Convert]::ToBase64String($cert.RawData))
    return
}
$expected = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($Certificate))
if ($expected.Subject -cne $subject -or $expected.Issuer -cne $subject) { throw 'Unexpected certificate identity' }
if ($Action -ne 'Verify') {
    $path = Join-Path $store $expected.Thumbprint
    $cert = Get-Item -LiteralPath $path
    if (-not $cert.HasPrivateKey -or [Convert]::ToBase64String($cert.RawData) -cne $Certificate) {
        throw 'Signing key does not match this build'
    }
    if ($Action -eq 'Remove') {
        Remove-Item -LiteralPath $path -DeleteKey -Force
        if (Test-Path -LiteralPath $path) { throw 'Signing certificate cleanup failed' }
        return
    }
    $key = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
    try {
        if ($key.Key.ExportPolicy -ne [System.Security.Cryptography.CngExportPolicies]::None) {
            throw 'Signing key must be non-exportable'
        }
    } finally { $key.Dispose() }
    $kits = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin'
    $tool = Get-ChildItem -Path "$kits\10.*\x64\signtool.exe" -File |
        Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
    if (-not $tool) { throw 'Windows SDK x64 SignTool is required' }
    & $tool.FullName sign /s My /sha1 $cert.Thumbprint /fd SHA256 /d 'ZeroWall Science' $File
    if ($LASTEXITCODE -ne 0) { throw "SignTool failed with exit code $LASTEXITCODE" }
}

# PowerShell maps several chain and signature failures to UnknownError. Only the exact
# untrusted-root result is expected for this pinned, self-signed certificate.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Authenticode {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class FileInfo {
        public uint size = (uint)Marshal.SizeOf<FileInfo>();
        public string path;
        public IntPtr handle, subject;
    }
    [StructLayout(LayoutKind.Sequential)]
    public class TrustData {
        public uint size = (uint)Marshal.SizeOf<TrustData>();
        public IntPtr callbacks, client;
        public uint ui = 2, revocation, choice = 1;
        public IntPtr file;
        public uint stateAction;
        public IntPtr state, url;
        public uint flags, context;
        public IntPtr settings;
    }
    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern uint WinVerifyTrust(IntPtr owner, ref Guid action, TrustData data);
    public static uint Verify(string path) {
        var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
        var info = new FileInfo { path = path };
        var data = new TrustData { file = Marshal.AllocHGlobal(Marshal.SizeOf<FileInfo>()) };
        try {
            Marshal.StructureToPtr(info, data.file, false);
            try { return WinVerifyTrust(new IntPtr(-1), ref action, data); }
            finally { Marshal.DestroyStructure<FileInfo>(data.file); }
        } finally { Marshal.FreeHGlobal(data.file); }
    }
}
'@
$status = [Authenticode]::Verify($File)
if ($status -ne 0x800B0109u) { throw ('Unexpected WinVerifyTrust result 0x{0:X8}' -f $status) }
$signature = Get-AuthenticodeSignature -LiteralPath $File
if ($signature.SignatureType -ne 'Authenticode' -or [Convert]::ToBase64String($signature.SignerCertificate.RawData) -cne $Certificate) {
    throw 'Embedded Authenticode certificate does not match this build'
}
