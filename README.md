# GLaDOS — Local-First Agentic OS (v0.1)

> *"Oh. It's you. It's been a long time. How have you been?"*

**GLaDOS** es un asistente virtual y Sistema Operativo Agéntico inspirado en Jarvis y en la IA de Aperture Science (Portal / Half-Life):

- **Instalación sin fricción (cero compilación C++ en Windows):** funciona directamente sobre **Node.js 22.13+ / 24+** usando `node:sqlite` nativo con FTS5 y cifrado AES-256-GCM integrado.
- **Cerebro 100% agnóstico de modelo (con inicio de sesión por suscripción, CLIs oficiales o API Key):**
  - **Suscripciones OAuth sin coste por token:** OpenAI ChatGPT Plus/Pro (`openai-codex/*`, OAuth navegador o código de dispositivo) y GitHub Copilot (`github-copilot/*`, OAuth o `gh` CLI — incluye GPT, Claude y Gemini incluso con Copilot Free).
  - **Suscripciones vía CLI oficial:** **Claude Code CLI** (`claude-cli/sonnet`, `opus`, `haiku` con tu suscripción Claude Pro/Max tras `claude login`) y **Gemini CLI** (`gemini-cli/gemini-2.5-pro`, `gemini-2.5-flash` con tu cuenta de Google).
  - **API Keys y modelos locales:** Google Gemini (con Free Tier en AI Studio), Anthropic (API Key o `setup-token`), OpenAI, OpenRouter, DeepSeek, Groq, xAI, **Ollama** y **LM Studio**. Cada agente puede usar su propio modelo.
- **Orquestación híbrida (sin antipatrones de grafos rígidos):**
  1. **GLaDOS (Loop ReAct único y ágil)** con streaming WebSocket, ejecución paralela de tools de solo lectura, micro-compactación y volcado a disco de outputs grandes.
  2. **Subagentes efímeros** (`spawn_subagent`) para tareas paralelas o exploraciones aisladas.
  3. **Agentes persistentes del sistema** (`~/.glados/agents/*.md`, como `@coder` y `@researcher`) con personalidad, tools y modelo propio.
- **Memoria estilo Obsidian:** carpeta Markdown estándar (`~/.glados/vault/` o tu propio vault de Obsidian) con `SOUL.md`, `USER.md`, `Daily/`, `[[wikilinks]]`, backlinks e índice SQLite FTS5 automático.
- **Seguridad HITL interactiva:** aprobación en pantalla antes de editar archivos o ejecutar comandos shell, más protección *read-before-write* con verificación de `mtime`.

---

## Arranque rápido

Requisitos: **Node.js >= 22.13** (recomendado Node 24).

```bash
# 1. Instalar dependencias (sin compilación nativa)
npm install

# 2. Compilar paquetes compartidos y arrancar en modo desarrollo (Daemon + Web UI)
npm --workspace=@glados/shared run build
npm run dev
```

Abre **http://localhost:5173** en tu navegador: el **Setup Wizard** te guiará en menos de un minuto para conectar tu modelo (cloud u Ollama/LM Studio) y elegir tu Vault.

### Modo producción (un único puerto y proceso)

```bash
npm run build
npm start
```

El daemon Hono servirá tanto la API/WebSocket como la interfaz web en **http://localhost:4242**.

### Overlay flotante de escritorio (HUD estilo Skydive)

```bash
npm run build
npm run overlay
```

Lanza el HUD flotante siempre encima (*always-on-top*) en Electron con icono en la bandeja del sistema, autoarranque del daemon, anillo visual click-through cuando GLaDOS hace clic en pantalla y atajos globales (`Alt+Space` / `Ctrl+Shift+G` para abrir/ocultar, `Ctrl+Shift+Esc` como Kill Switch global).

---

## Estructura del proyecto

```text
GLaDOS/
├── packages/shared/   # Tipos TypeScript y schemas Zod compartidos
├── apps/daemon/       # Backend Hono + WebSocket + ReAct Engine + Vault FTS5 + Desktop Bridge
├── apps/web/          # Interfaz Aperture Labs (Vite + React + Tailwind) + vista Overlay HUD
└── apps/overlay/      # Companion Electron flotante (System Tray + Hotkeys globales + Target Ring)
```

## Scripts útiles

| Comando | Descripción |
| :--- | :--- |
| `npm run dev` | Levanta el daemon (`:4242`) y la Web UI (`:5173`) en paralelo |
| `npm run build` | Compila `shared`, `daemon` y `web` |
| `npm start` | Arranca el daemon sirviendo todo en `http://localhost:4242` |
| `npm run overlay` | Lanza el HUD flotante de escritorio (autoarranca el daemon si no está activo) |
| `npm run typecheck` | Comprobación estricta de tipos TypeScript en todos los workspaces |
| `npm test` | Ejecuta la suite de tests del daemon con Vitest |

