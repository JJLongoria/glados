import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

function startProcess(name, args, colorCode) {
  const child = spawn(npmCmd, args, {
    stdio: ["inherit", "pipe", "pipe"],
    shell: isWin,
  });

  const prefix = `\x1b[${colorCode}m[${name}]\x1b[0m `;
  const pipeLines = (stream, target) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        target.write(`${prefix}${line}\n`);
      }
    });
    stream.on("end", () => {
      if (buffer.length > 0) target.write(`${prefix}${buffer}\n`);
    });
  };

  pipeLines(child.stdout, process.stdout);
  pipeLines(child.stderr, process.stderr);

  child.on("exit", (code) => {
    if (code && code !== 0) {
      process.stderr.write(`${prefix}exited with code ${code}\n`);
    }
  });

  return child;
}

const daemon = startProcess("daemon", ["--workspace=@glados/daemon", "run", "dev"], 33);
const web = startProcess("web", ["--workspace=@glados/web", "run", "dev"], 36);

function shutdown() {
  daemon.kill();
  web.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

