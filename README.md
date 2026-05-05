# Apps Monitor

Real-time system monitoring dashboard for Linux servers.

## Features

- 🖥️ System info (hostname, uptime, CPU, RAM, load average)
- 💻 Top processes with CPU & RAM usage (sortable)
- 🛡️ Listening ports with process names
- 🐳 Docker container name mapping for ports
- 🌐 Active network connections
- ⚙️ Running systemd services
- 🌙 Dark theme with auto-refresh

## Installation

```bash
# Install dependencies (Node.js required)
npm install

# Or run directly (no dependencies needed)
node server.js
```

## Systemd Service

```bash
# Copy service file
sudo cp apps-monitor.service /etc/systemd/system/

# Enable and start
sudo systemctl daemon-reload
sudo systemctl enable apps-monitor
sudo systemctl start apps-monitor
```

## Usage

Access the dashboard at `http://localhost:9876`

API endpoint: `http://localhost:9876/api`

## Configuration

Default port: `9876` (edit `PORT` in `server.js`)

## Requirements

- Node.js v14+
- Linux with `ss` or `netstat`
- Docker (optional, for container name mapping)
- systemd (optional, for service monitoring)

## License

MIT
