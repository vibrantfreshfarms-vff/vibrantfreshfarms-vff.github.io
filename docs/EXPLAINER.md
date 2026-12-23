# Simple explanation for staff/management

## 30-second version

“The website is still hosted at our familiar GitHub Pages address. During work hours, a Windows computer at the farm runs the API and database. The HTTPS endpoint lets the website reach it from anywhere. The backend database verifies sign-in, permissions, and shared records. If the farm computer or connection is unavailable, users cannot enter the farm app or save edits; browser copies and offline upload queues are not used.”

## Point to the boxes

1. **Staff browsers:** 10–12 people use normal phones/computers and log in to the app. They are not enrolled as Tailscale users.
2. **GitHub Pages:** hosts the static website and keeps its public bookmark stable.
3. **Tailscale Funnel:** publishes only the API over HTTPS using a stable `*.ts.net` hostname. It does not expose the database or Windows desktop.
4. **Windows PC:** runs the API and SQLite database locally. Start/stop it for the daily operating window.
5. **Online-only access:** the API verifies every sign-in and receives record changes directly. If it is unreachable, app access closes and no new farm data is saved locally or replayed later.

See [`system-diagram.svg`](system-diagram.svg) for the visual.
