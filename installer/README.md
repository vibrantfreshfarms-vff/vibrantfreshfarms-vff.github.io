# Windows setup executable

This folder contains the Inno Setup recipe for `VibrantFreshTrackerSetup.exe`. The installer copies the Windows app files into the current user's Local AppData Programs folder, adds Start Menu shortcuts, and offers to launch the setup wizard. It does not install as a Windows service and does not silently create a Tailscale account or approve Funnel.

## Build the EXE using GitHub Actions

1. Upload/commit this project to the public Pages repository (or another private build repository you control; the published GitHub Pages site itself may require public visibility on GitHub Free).
2. Open **Actions → Build Windows Setup Installer → Run workflow**.
3. Wait for the job to succeed, then open its **Artifacts** section and download `VibrantFreshTrackerSetup-Windows`.
4. Extract the artifact and run `VibrantFreshTrackerSetup.exe` on the Windows laptop.

You can also build it on a Windows PC with Inno Setup 6 installed by running `Build-Windows-Installer.bat`.

The workflow uses a GitHub-hosted Windows runner and Inno Setup. It needs no GitHub PAT, Tailscale credential, or deployment secret. The artifact is retained for 14 days by GitHub Actions; save a copy locally.

## What the installer does and does not do

- Installs the tracker app files for the current Windows user and creates Start Menu shortcuts.
- Offers to launch `Setup-Windows.bat`, which checks Python/Tkinter and opens the official Python download page when missing, then opens the setup wizard when prerequisites are present.
- The wizard creates the local database/admin, applies the GitHub Pages origin, and can register backend startup at Windows sign-in.
- Tailscale must still be installed and signed into by a person. Funnel's first-time approval must be completed by a person. The printed HTTPS Funnel URL must then be added manually as the GitHub repository variable `VFF_API_BASE`, followed by a Pages redeploy.
- Backend startup is user-session startup, not a Windows service. Keep the laptop powered, online, and signed in during use.

The setup executable is built on GitHub's Windows runner, but still test it on a disposable/second Windows account before relying on it. This workspace cannot run or certify the resulting Windows binary before the Actions workflow builds it.
