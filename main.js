'use strict';

const { Plugin, Notice, MarkdownRenderer, Component } = require('obsidian');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BODY_CLASS = 'dude-pdf-export';

class DudePdfPlugin extends Plugin {
  async onload() {
    this.addCommand({
      id: 'dude-export-pdf',
      name: 'Export to PDF... (Dude branding)',
      callback: () => this.exportPdf(),
    });
  }

  async exportPdf() {
    const active = this.app.workspace.getActiveFile();
    if (!active) {
      new Notice('No active note.');
      return;
    }

    let win;
    try {
      const remote = this.getRemote();
      if (!remote) {
        new Notice('Electron remote unavailable in this Obsidian build.');
        return;
      }

      const html = await this.buildHtml(active);
      const tmpHtml = path.join(os.tmpdir(), `dude-pdf-${Date.now()}.html`);
      fs.writeFileSync(tmpHtml, html, 'utf8');

      const { BrowserWindow, dialog } = remote;
      win = new BrowserWindow({
        show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true },
      });

      await win.loadFile(tmpHtml);
      try {
        await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 400));

      const buffer = await win.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: { marginType: 'none' },
        landscape: false,
        preferCSSPageSize: true,
      });

      try { fs.unlinkSync(tmpHtml); } catch (_) {}

      const result = await dialog.showSaveDialog({
        defaultPath: active.basename + '.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });

      if (!result.canceled && result.filePath) {
        fs.writeFileSync(result.filePath, buffer);
        new Notice('PDF saved: ' + path.basename(result.filePath));
      }
    } catch (e) {
      console.error('Dude PDF export failed:', e);
      new Notice('PDF export failed: ' + (e?.message || e));
    } finally {
      if (win && !win.isDestroyed()) win.close();
    }
  }

  getRemote() {
    try { return require('@electron/remote'); } catch (_) {}
    try { return require('electron').remote; } catch (_) {}
    return null;
  }

  async buildHtml(file) {
    const markdown = await this.app.vault.cachedRead(file);

    const container = document.createElement('div');
    container.className = 'markdown-preview-view markdown-rendered';

    const component = new Component();
    component.load();
    if (typeof MarkdownRenderer.render === 'function') {
      await MarkdownRenderer.render(this.app, markdown, container, file.path, component);
    } else {
      await MarkdownRenderer.renderMarkdown(markdown, container, file.path, component);
    }
    component.unload();

    container.querySelectorAll('img[src]').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src.startsWith('app://local/')) {
        const cleaned = src.replace(/^app:\/\/local\//, '').split('?')[0];
        img.setAttribute('src', 'file:///' + decodeURI(cleaned));
      }
    });

    let stylesCss = await this.app.vault.adapter.read(`${this.manifest.dir}/styles.css`);

    const adapter = this.app.vault.adapter;
    const fontUrl = (rel) => {
      const abs = typeof adapter.getFullPath === 'function'
        ? adapter.getFullPath(rel)
        : path.join(adapter.basePath || '', rel);
      return 'file://' + abs.split('/').map(encodeURIComponent).join('/');
    };

    stylesCss = stylesCss
      .replace('__DUDE_FONT_URL__', fontUrl(`${this.manifest.dir}/fonts/geist.woff2`))
      .replace('__DUDE_FONT_CIRCULAR_500__', fontUrl(`${this.manifest.dir}/fonts/circular-500.ttf`))
      .replace('__DUDE_FONT_CIRCULAR_600__', fontUrl(`${this.manifest.dir}/fonts/circular-600.ttf`))
      .replace('__DUDE_FONT_CIRCULAR_700__', fontUrl(`${this.manifest.dir}/fonts/circular-700.ttf`));

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>${stylesCss}</style>
</head>
<body class="${BODY_CLASS}">
${container.outerHTML}
</body>
</html>`;
  }
}

module.exports = DudePdfPlugin;
