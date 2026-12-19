#ifndef SourceRoot
  #define SourceRoot ".."
#endif

#define AppName "Vibrant Fresh Tracker"
#define AppVersion "1.0.0"
#define Publisher "Vibrant Fresh Farms"

[Setup]
AppId={{9C398714-6ED2-4DB2-9F2B-56A6BA91CE0E}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#Publisher}
DefaultDirName={localappdata}\Programs\Vibrant Fresh Tracker
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputBaseFilename=VibrantFreshTrackerSetup
OutputDir=..\installer-output
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "{#SourceRoot}\backend\*.py"; DestDir: "{app}\backend"; Flags: ignoreversion
Source: "{#SourceRoot}\index.html"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\api-config.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\manifest.webmanifest"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\sw.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\icon.svg"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\Setup-Windows.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\Start-Windows.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceRoot}\WINDOWS-START-HERE.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Setup / Repair Wizard"; Filename: "{app}\Setup-Windows.bat"
Name: "{group}\Start Backend"; Filename: "{app}\Start-Windows.bat"
Name: "{group}\Windows Quick Start"; Filename: "{app}\WINDOWS-START-HERE.txt"
Name: "{autodesktop}\Vibrant Fresh Tracker Setup"; Filename: "{app}\Setup-Windows.bat"; Tasks: desktopicon

[Run]
Filename: "{app}\Setup-Windows.bat"; Description: "Open the setup wizard now"; Flags: postinstall shellexec skipifsilent

[UninstallRun]
Filename: "{sys}\schtasks.exe"; Parameters: "/Delete /TN ""Vibrant Fresh Tracker Backend"" /F"; Flags: runhidden; RunOnceId: "RemoveVibrantBackendTask"
