#define AppVersion "1.0.0"

[Setup]
AppId={{FD872243-A198-4DB2-9B80-B8CC47B2C321}
AppName=Vibrant Fresh Tracker Setup
AppVersion={#AppVersion}
AppPublisher=Vibrant Fresh Farms
DefaultDirName={commonappdata}\VFFTracker\SetupSource
DisableDirPage=yes
DisableProgramGroupPage=yes
Uninstallable=no
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64
OutputDir=..\dist
OutputBaseFilename=VibrantFreshTrackerSetup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes

[Files]
Source: "..\backend\*"; DestDir: "{app}\backend"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*;data\*;.env;*.sqlite*;*.db*;*.log;test\*"
Source: "*.ps1"; DestDir: "{app}\windows-installer"; Flags: ignoreversion
Source: "*.cmd"; DestDir: "{app}\windows-installer"; Flags: ignoreversion
Source: "..\docs\*"; DestDir: "{app}\docs"; Flags: ignoreversion recursesubdirs createallsubdirs

[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\windows-installer\Install.ps1"""; WorkingDir: "{app}\windows-installer"; Description: "Run the guided VFF Tracker setup"; Flags: postinstall nowait shellexec skipifsilent
