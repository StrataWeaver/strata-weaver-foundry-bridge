// Archivo: src/main.ts
// Strata Weaver Bridge — Foundry VTT Module (Compatible with v12, v13 & v14)
import './styles.css';

const MODULE_ID = 'strata-weaver-foundry-bridge';
const DAILY_LOG_TEMPLATE = `modules/${MODULE_ID}/dist/templates/daily-log.hbs`;
const PANEL_LOGO_PATH = `modules/${MODULE_ID}/dist/assets/sw-icon/icon.png`;

let sidebarObserver: MutationObserver | null = null;

function getFoundryGlobal(): any {
  return (globalThis as any).foundry;
}

function getLoadTemplates(): ((paths: string[]) => Promise<unknown>) | undefined {
  const f = getFoundryGlobal();
  return f?.applications?.handlebars?.loadTemplates ?? (globalThis as any).loadTemplates;
}

function getRenderTemplate(): ((path: string, data: unknown) => Promise<string>) | undefined {
  const f = getFoundryGlobal();
  return f?.applications?.handlebars?.renderTemplate ?? (globalThis as any).renderTemplate;
}

function getSaveDataToFile(): ((data: string, type: string, filename: string) => void) | undefined {
  const f = getFoundryGlobal();
  return f?.utils?.saveDataToFile ?? (globalThis as any).saveDataToFile;
}

function isCurrentUserGM(): boolean {
  return Boolean((globalThis as any).game?.user?.isGM);
}

Hooks.once('init', () => {
  console.log('Strata Weaver Bridge | Initializing...');
  const loadTpl = getLoadTemplates();
  if (typeof loadTpl === 'function') {
    loadTpl([DAILY_LOG_TEMPLATE]);
  }
});

// Fires for both the main sidebar ChatLog and pop-out ChatLog instances (v12, v13, v14)
Hooks.on('renderChatLog', (_app: any, html: any) => {
  if (!isCurrentUserGM()) return;
  const htmlElement = html instanceof HTMLElement ? html : html?.[0];
  if (htmlElement instanceof HTMLElement) {
    injectControlPanel(htmlElement);
  }
});

Hooks.once('ready', () => {
  if (!isCurrentUserGM()) return;

  console.log('Strata Weaver Bridge | Foundry is ready. Setting up GM panel...');
  const chatTab = document.querySelector('#chat');
  if (chatTab instanceof HTMLElement) {
    injectControlPanel(chatTab);
  }
  setupPersistentObserver();
});

function setupPersistentObserver(): void {
  if (sidebarObserver) return;

  const target = document.querySelector('#sidebar') ?? document.body;
  sidebarObserver = new MutationObserver(() => {
    const chatTab = document.querySelector('#chat');
    if (!(chatTab instanceof HTMLElement)) return;

    if (!chatTab.querySelector('.sw-control-panel')) {
      injectControlPanel(chatTab);
    }
  });

  sidebarObserver.observe(target, { childList: true, subtree: true });
}

function injectControlPanel(chatElement: HTMLElement): void {
  if (!isCurrentUserGM()) return;
  if (chatElement.querySelector('.sw-control-panel')) return;

  const chatControls = chatElement.querySelector('#chat-controls');
  if (!chatControls) return;

  // Use ownerDocument so injection also works cleanly inside v14 pop-out windows
  const ownerDoc = chatElement.ownerDocument || document;
  const panel = ownerDoc.createElement('div');
  panel.className = 'sw-control-panel';

  // IMPORTANT: Use data-sw-action (NEVER data-action) so ApplicationV2 ChatLog does not intercept clicks (e.g. data-action="export")
  panel.innerHTML = `
    <div class="sw-panel-header">
      <img src="${PANEL_LOGO_PATH}" alt="SW" class="sw-panel-logo" />
      <span class="sw-panel-title">Strata Weaver</span>
    </div>
    <div class="sw-panel-buttons">
      <button type="button" data-sw-action="export" class="sw-panel-btn" title="Export Scene &amp; Journals for Strata Weaver">
        <i class="fas fa-map-marked-alt"></i> Export
      </button>
      <button type="button" data-sw-action="daily-log" class="sw-panel-btn" title="Paste Daily Log from Clipboard">
        <i class="fas fa-cloud-sun"></i> Daily Log
      </button>
    </div>
  `;

  const btnLog = panel.querySelector('[data-sw-action="daily-log"]');
  btnLog?.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      const text = await navigator.clipboard.readText();
      await processClipboardData(text);
    } catch {
      await openManualPasteDialog();
    }
  });

  const btnExport = panel.querySelector('[data-sw-action="export"]');
  btnExport?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    exportActiveScene();
  });

  chatControls.parentNode?.insertBefore(panel, chatControls);
  console.log('Strata Weaver Bridge | Control Panel injected above chat controls.');
}

async function openManualPasteDialog(): Promise<void> {
  const DialogV2 = getFoundryGlobal()?.applications?.api?.DialogV2;

  // Native ApplicationV2 dialog for Foundry v13 & v14 (zero deprecation warnings)
  if (DialogV2?.prompt) {
    const pastedValue = await DialogV2.prompt({
      window: { title: 'Paste Strata Weaver Data' },
      content: `
        <textarea
          name="swPasteArea"
          rows="10"
          style="width: 100%; font-family: monospace; padding: 8px;"
          placeholder="Paste JSON here..."
        ></textarea>
      `,
      ok: {
        label: 'Post to Chat',
        icon: 'fas fa-check',
        callback: (_event: any, button: any) => button.form?.elements?.swPasteArea?.value ?? ''
      },
      rejectClose: false
    });

    if (typeof pastedValue === 'string' && pastedValue.trim()) {
      await processClipboardData(pastedValue);
    }
    return;
  }

  // Backwards-compatible fallback for Foundry v12
  const ClassicDialog = (globalThis as any).Dialog;
  if (!ClassicDialog) return;

  new ClassicDialog({
    title: 'Paste Strata Weaver Data',
    content: `<textarea id="sw-paste-area" style="width:100%; height:200px; background: rgba(0,0,0,0.1); color: inherit; border: 1px solid rgba(255,255,255,0.2); padding: 8px; font-family: monospace;" placeholder="Paste JSON here..."></textarea>`,
    buttons: {
      post: {
        icon: '<i class="fas fa-check"></i>',
        label: 'Post to Chat',
        callback: (dialogHtml: any) => {
          const element = dialogHtml instanceof HTMLElement ? dialogHtml : dialogHtml?.[0];
          const textArea = element?.querySelector('#sw-paste-area') as HTMLTextAreaElement | null;
          const val = textArea?.value || '';
          processClipboardData(val);
        }
      }
    },
    default: 'post'
  }).render(true);
}

function exportActiveScene(): void {
  const g = globalThis as any;
  const activeCanvas = g.canvas;
  const notifications = g.ui?.notifications;

  if (!activeCanvas || !activeCanvas.scene) {
    notifications?.warn('Strata Weaver | No active scene found. Please view a scene first.');
    return;
  }

  const scene = activeCanvas.scene;
  const allNotes: any[] = Array.from(scene.notes ?? []);

  if (allNotes.length === 0) {
    notifications?.warn('Strata Weaver | No Map Notes found in this scene.');
    return;
  }

  // Foundry v14 Scene Levels awareness: if a scene has multiple levels, export only notes on the active level
  const activeLevelId: string | null = activeCanvas.level?.id ?? null;
  const isMultiLevel = Boolean(scene.levels && scene.levels.size > 1 && activeLevelId);
  const exportNotes = isMultiLevel
    ? allNotes.filter((note) => {
        const levels = note.levels;
        if (!levels) return true;
        if (levels instanceof Set) return levels.size === 0 || levels.has(activeLevelId);
        if (Array.isArray(levels)) return levels.length === 0 || levels.includes(activeLevelId);
        return true;
      })
    : allNotes;

  if (exportNotes.length === 0) {
    notifications?.warn('Strata Weaver | No Map Notes found on the active scene level.');
    return;
  }

  // 1. Collect unique JournalEntry IDs linked to exported notes
  const journalIds = new Set<string>();
  exportNotes.forEach((note) => {
    if (note.entryId) journalIds.add(note.entryId);
  });

  // 2. Serialize linked JournalEntry documents
  const journals: any[] = [];
  journalIds.forEach((id) => {
    const journal = g.game?.journal?.get(id);
    if (journal) journals.push(journal.toObject());
  });

  // 3. Serialize Scene (filtering notes if multi-level in v14)
  const sceneData = scene.toObject();
  if (isMultiLevel) {
    const allowedNoteIds = new Set(exportNotes.map((n) => n.id));
    sceneData.notes = (sceneData.notes ?? []).filter((n: any) => allowedNoteIds.has(n._id));
  }

  const exportPackage = {
    type: 'StrataWeaverExport',
    version: '1.0',
    scene: sceneData,
    journals
  };

  notifications?.info(
    `Strata Weaver | Exporting Scene and ${journals.length} Journal(s) as a single package...`
  );

  const safeSceneName = String(scene.name || 'scene').replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `sw-export-${safeSceneName}.json`;
  const saveFile = getSaveDataToFile();
  if (typeof saveFile === 'function') {
    saveFile(JSON.stringify(exportPackage, null, 2), 'application/json', filename);
  }
}

async function processClipboardData(rawText: string): Promise<void> {
  const g = globalThis as any;
  const notifications = g.ui?.notifications;

  try {
    const data = JSON.parse(rawText);

    if (data.source !== 'strata-weaver') {
      notifications?.warn('Clipboard data is not from Strata Weaver.');
      return;
    }

    const renderTpl = getRenderTemplate();
    if (typeof renderTpl !== 'function') {
      throw new Error('renderTemplate helper is unavailable.');
    }

    const content = await renderTpl(DAILY_LOG_TEMPLATE, data);

    await g.ChatMessage.create({
      content,
      speaker: { alias: 'Strata Weaver' }
    });

    notifications?.info('Strata Weaver log posted!');
  } catch (err) {
    console.error('Strata Weaver Bridge Error:', err);
    notifications?.error('Failed to parse Strata Weaver data. Make sure you copied it correctly.');
  }
}