const http = require('http');
const { execSync } = require('child_process');
const os = require('os');

const PORT = 9876;

function getDockerPortMap() {
  // Build a map of hostPort -> containerName from docker ps
  const portMap = {};
  try {
    const raw = execSync("docker ps --format '{{.Ports}}\t{{.Names}}' 2>/dev/null", { encoding: 'utf8' });
    for (const line of raw.trim().split('\n')) {
      if (!line.trim()) continue;
      const [portsStr, name] = line.split('\t');
      if (!portsStr || !name) continue;
      // Parse port mappings like "0.0.0.0:8080->80/tcp, 0.0.0.0:443->443/tcp"
      const mappings = portsStr.split(',');
      for (const m of mappings) {
        const match = m.trim().match(/(\d+\.\d+\.\d+\.\d+|::):(\d+(?:-\d+)?)->/);
        if (match) {
          const portRange = match[2];
          if (portRange.includes('-')) {
            const [start, end] = portRange.split('-').map(Number);
            for (let p = start; p <= end; p++) {
              portMap[String(p)] = name;
            }
          } else {
            portMap[portRange] = name;
          }
        }
      }
    }
  } catch (e) {}
  return portMap;
}

function getListeningPorts() {
  try {
    const dockerMap = getDockerPortMap();
    const raw = execSync("ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null", { encoding: 'utf8' });
    const lines = raw.trim().split('\n').slice(1); // skip header
    const results = [];

    for (const line of lines) {
      const parts = line.split(/\s+/);
      if (parts.length < 5) continue;

      let localAddr, state, process;

      // ss format
      if (parts[0] === 'LISTEN') {
        localAddr = parts[3];
        process = parts[5] || '';
      } else {
        // netstat format or ss with State column
        const stateIdx = parts.findIndex(p => p === 'LISTEN');
        if (stateIdx === -1) continue;
        localAddr = parts[stateIdx - 2] || parts[3];
        process = parts[stateIdx + 1] || '';
      }

      // Parse address and port
      let addr = '', port = '';
      if (localAddr) {
        const lastColon = localAddr.lastIndexOf(':');
        if (lastColon !== -1) {
          addr = localAddr.substring(0, lastColon);
          port = localAddr.substring(lastColon + 1);
        }
      }

      // Extract process name from ss users:(("name",pid=xxx,...))
      let procName = '-';
      const procMatch = process.match(/\(\("([^"]+)"/);
      if (procMatch) {
        procName = procMatch[1];
      } else if (process && process !== '-') {
        const pMatch = process.match(/\/(.+)/);
        if (pMatch) procName = pMatch[1];
      }

      // Replace docker-proxy with actual container name
      if (procName === 'docker-proxy' && port && dockerMap[port]) {
        procName = `🐳 ${dockerMap[port]}`;
      }

      if (port) {
        results.push({ addr: addr || '*', port, process: procName, state: 'LISTEN' });
      }
    }

    return results;
  } catch (e) {
    return [];
  }
}

function getActiveConnections() {
  try {
    const raw = execSync("ss -tnp 2>/dev/null | grep ESTAB | head -50", { encoding: 'utf8' });
    const lines = raw.trim().split('\n');
    const results = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 5) continue;

      const local = parts[3] || '';
      const peer = parts[4] || '';
      const process = parts[5] || '';

      let procName = '-';
      const procMatch = process.match(/\(\("([^"]+)"/);
      if (procMatch) procName = procMatch[1];

      results.push({ local, peer, process: procName });
    }

    return results;
  } catch (e) {
    return [];
  }
}

function getSystemInfo() {
  const uptime = os.uptime();
  const days = Math.floor(uptime / 86400);
  const hours = Math.floor((uptime % 86400) / 3600);
  const mins = Math.floor((uptime % 3600) / 60);

  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMem: (os.totalmem() / 1024 / 1024 / 1024).toFixed(2) + ' GB',
    freeMem: (os.freemem() / 1024 / 1024 / 1024).toFixed(2) + ' GB',
    uptime: `${days}d ${hours}h ${mins}m`,
    loadAvg: os.loadavg().map(l => l.toFixed(2)).join(', ')
  };
}

function getRunningServices() {
  try {
    const raw = execSync("systemctl list-units --type=service --state=running --no-pager --no-legend 2>/dev/null | head -40", { encoding: 'utf8' });
    return raw.trim().split('\n').map(line => {
      const parts = line.trim().split(/\s+/);
      return { name: parts[0] || '', status: parts[2] || '', sub: parts[3] || '' };
    }).filter(s => s.name);
  } catch (e) {
    return [];
  }
}

function getProcessResources() {
  try {
    // Get top processes by CPU and memory
    const raw = execSync("ps aux --sort=-%cpu 2>/dev/null | head -21", { encoding: 'utf8' });
    const lines = raw.trim().split('\n').slice(1); // skip header
    return lines.map(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 11) return null;
      return {
        user: parts[0],
        pid: parts[1],
        cpu: parseFloat(parts[2]) || 0,
        mem: parseFloat(parts[3]) || 0,
        vsz: parts[4],
        rss: (parseInt(parts[5]) / 1024).toFixed(1), // KB to MB
        command: parts.slice(10).join(' ').substring(0, 60)
      };
    }).filter(p => p && (p.cpu > 0.1 || p.mem > 0.5) && !p.command.includes('ps aux'));
  } catch (e) {
    return [];
  }
}

function renderHTML(sysInfo, ports, connections, services, processes) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Apps Monitor — ${sysInfo.hostname}</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🖥️</text></svg>">
<meta http-equiv="refresh" content="10">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; background: #0a0e14; color: #e7e9ea; padding: 20px; min-height: 100vh; }
  h1 { background: linear-gradient(135deg, #7ecfff, #a78bfa); -webkit-background-clip: text; -webkit-text-fill-color: transparent; margin-bottom: 5px; font-size: 1.8em; }
  .subtitle { color: #71767b; margin-bottom: 25px; font-size: 0.9em; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 15px; margin-bottom: 30px; }
  .card { background: linear-gradient(145deg, #141d2b, #1a2744); border-radius: 12px; padding: 18px; border: 1px solid #2a3a5a; transition: transform 0.2s, box-shadow 0.2s; }
  .card:hover { transform: translateY(-2px); box-shadow: 0 8px 25px rgba(126, 207, 255, 0.1); border-color: #3a5a7a; }
  .card-label { color: #8899aa; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.5px; }
  .card-value { color: #7ecfff; font-size: 1.5em; font-weight: bold; margin-top: 6px; }
  h2 { color: #a78bfa; margin: 25px 0 12px; font-size: 1.2em; border-bottom: 1px solid #2a3a5a; padding-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 25px; border-radius: 8px; overflow: hidden; }
  th { background: #141d2b; color: #8899aa; text-align: left; padding: 10px 14px; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.5px; }
  td { padding: 10px 14px; border-bottom: 1px solid #1a2332; font-size: 0.9em; transition: background 0.15s; }
  tr:hover td { background: #141d2b; }
  .port-num { color: #f7c948; font-weight: bold; font-family: 'JetBrains Mono', 'Fira Code', monospace; }
  .proc-name { color: #7ecfff; font-family: 'JetBrains Mono', 'Fira Code', monospace; font-size: 0.85em; }
  .badge { display: inline-block; padding: 3px 10px; border-radius: 6px; font-size: 0.75em; font-weight: 600; }
  .badge-listen { background: #1a3a2a; color: #4ade80; box-shadow: 0 0 8px rgba(74, 222, 128, 0.15); }
  .badge-running { background: #1a2a3a; color: #60a5fa; box-shadow: 0 0 8px rgba(96, 165, 250, 0.15); }
  .footer { color: #71767b; font-size: 0.8em; margin-top: 30px; text-align: center; padding: 15px; border-top: 1px solid #1a2332; }
  .pulse { animation: pulse 2s infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.6; } }
  .status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #4ade80; margin-right: 6px; box-shadow: 0 0 6px #4ade80; }
  .filter-bar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
  .filter-label { color: #8899aa; font-size: 0.85em; }
  .filter-btn { background: #1a2332; border: 1px solid #2a3a5a; color: #8899aa; padding: 5px 12px; border-radius: 6px; cursor: pointer; font-size: 0.8em; transition: all 0.2s; }
  .filter-btn:hover { border-color: #7ecfff; color: #7ecfff; }
  .filter-btn.active { background: #1a3a5a; border-color: #7ecfff; color: #7ecfff; font-weight: 600; }
</style>
</head>
<body>
<h1>🖥️ Apps Monitor</h1>
<p class="subtitle"><span class="status-dot pulse"></span>${sysInfo.hostname} — live · auto-refresh 10s</p>

<div class="grid">
  <div class="card"><div class="card-label">🏠 Hostname</div><div class="card-value">${sysInfo.hostname}</div></div>
  <div class="card"><div class="card-label">⏱️ Uptime</div><div class="card-value">${sysInfo.uptime}</div></div>
  <div class="card"><div class="card-label">🧠 CPU Cores</div><div class="card-value">${sysInfo.cpus}</div></div>
  <div class="card"><div class="card-label">💾 Memory</div><div class="card-value">${sysInfo.freeMem} / ${sysInfo.totalMem}</div></div>
  <div class="card"><div class="card-label">📊 Load Avg</div><div class="card-value">${sysInfo.loadAvg}</div></div>
  <div class="card"><div class="card-label">🔌 Listening Ports</div><div class="card-value">${ports.length}</div></div>
</div>

<h2>💻 Top Processes — CPU & RAM</h2>
<div class="filter-bar">
  <span class="filter-label">🔍 Sort by:</span>
  <button class="filter-btn active" onclick="sortProcesses('cpu-desc')">CPU ⬇️</button>
  <button class="filter-btn" onclick="sortProcesses('cpu-asc')">CPU ⬆️</button>
  <button class="filter-btn" onclick="sortProcesses('ram-desc')">RAM ⬇️</button>
  <button class="filter-btn" onclick="sortProcesses('ram-asc')">RAM ⬆️</button>
</div>
<table id="proc-table">
<thead><tr><th>PID</th><th>User</th><th>CPU %</th><th>RAM %</th><th>RAM (MB)</th><th>Command</th></tr></thead>
<tbody>
${processes.map(p => `<tr data-cpu="${p.cpu}" data-ram="${p.mem}" data-rss="${p.rss}">
  <td class="port-num">${p.pid}</td>
  <td>${p.user}</td>
  <td><span style="color:${p.cpu > 50 ? '#ef4444' : p.cpu > 20 ? '#f7c948' : '#4ade80'}">${p.cpu.toFixed(1)}%</span></td>
  <td><span style="color:${p.mem > 30 ? '#ef4444' : p.mem > 10 ? '#f7c948' : '#4ade80'}">${p.mem.toFixed(1)}%</span></td>
  <td>${p.rss} MB</td>
  <td class="proc-name">${p.command}</td>
</tr>`).join('')}
</tbody>
</table>

<h2>🛡️ Listening Ports (${ports.length})</h2>
<table>
<tr><th>Port</th><th>Address</th><th>Process</th><th>State</th></tr>
${ports.sort((a, b) => parseInt(a.port) - parseInt(b.port)).map(p => `<tr>
  <td class="port-num">${p.port}</td>
  <td>${p.addr}</td>
  <td class="proc-name">${p.process}</td>
  <td><span class="badge badge-listen">${p.state}</span></td>
</tr>`).join('')}
</table>

<h2>🌐 Active Connections (${connections.length})</h2>
<table>
<tr><th>Local</th><th>Peer</th><th>Process</th></tr>
${connections.map(c => `<tr>
  <td>${c.local}</td>
  <td>${c.peer}</td>
  <td class="proc-name">${c.process}</td>
</tr>`).join('')}
</table>

<h2>⚙️ Running Services (${services.length})</h2>
<table>
<tr><th>Service</th><th>Status</th></tr>
${services.map(s => `<tr>
  <td>${s.name}</td>
  <td><span class="badge badge-running">${s.sub}</span></td>
</tr>`).join('')}
</table>

<div class="footer">✨ Apps Monitor v1.2 — Port ${PORT} — ${new Date().toISOString()}</div>
<script>
function sortProcesses(mode) {
  const table = document.getElementById('proc-table');
  const tbody = table.querySelector('tbody');
  const rows = Array.from(tbody.querySelectorAll('tr'));
  
  rows.sort((a, b) => {
    let valA, valB;
    if (mode.startsWith('cpu')) {
      valA = parseFloat(a.dataset.cpu);
      valB = parseFloat(b.dataset.cpu);
    } else {
      valA = parseFloat(a.dataset.ram);
      valB = parseFloat(b.dataset.ram);
    }
    return mode.endsWith('desc') ? valB - valA : valA - valB;
  });
  
  rows.forEach(row => tbody.appendChild(row));
  
  document.querySelectorAll('.filter-btn').forEach(btn => btn.classList.remove('active'));
  event.target.classList.add('active');
}
</script>
</body>
</html>`;
}

// API endpoint
function handleAPI(res) {
  const data = {
    system: getSystemInfo(),
    ports: getListeningPorts(),
    connections: getActiveConnections(),
    services: getRunningServices(),
    processes: getProcessResources(),
    timestamp: new Date().toISOString()
  };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data, null, 2));
}

const server = http.createServer((req, res) => {
  if (req.url === '/api') {
    return handleAPI(res);
  }

  const sysInfo = getSystemInfo();
  const ports = getListeningPorts();
  const connections = getActiveConnections();
  const services = getRunningServices();
  const processes = getProcessResources();

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(renderHTML(sysInfo, ports, connections, services, processes));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✨ Apps Monitor running on http://0.0.0.0:${PORT}`);
  console.log(`   Dashboard: http://localhost:${PORT}`);
  console.log(`   API: http://localhost:${PORT}/api`);
});
