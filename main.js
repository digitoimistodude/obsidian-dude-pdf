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

    await this.inlineImages(container, file);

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

  // Replace every local image/embed with an inline base64 data URI so the
  // detached print window never has to resolve a vault path. file:// URLs break
  // on spaces (the vault lives in ".../Brain dump") and wiki embeds (![[...]])
  // often never render an <img> at all in an off-screen render container.
  async inlineImages(container, file) {
    const adapter = this.app.vault.adapter;

    const fullPath = (rel) => (typeof adapter.getFullPath === 'function'
      ? adapter.getFullPath(rel)
      : path.join(adapter.basePath || '', rel));

    const mimeForExt = (ext) => {
      switch (String(ext || '').toLowerCase()) {
        case 'png': return 'image/png';
        case 'jpg':
        case 'jpeg': return 'image/jpeg';
        case 'gif': return 'image/gif';
        case 'svg': return 'image/svg+xml';
        case 'webp': return 'image/webp';
        case 'bmp': return 'image/bmp';
        case 'ico': return 'image/x-icon';
        case 'avif': return 'image/avif';
        default: return 'application/octet-stream';
      }
    };

    const dataUriFromAbs = (abs, ext) => {
      const buf = fs.readFileSync(abs);
      return `data:${mimeForExt(ext)};base64,${buf.toString('base64')}`;
    };

    // Resolve a vault link (from a wiki embed or a relative markdown image) to a
    // data URI, or return null if it isn't a local image we can read.
    const dataUriFromLink = (raw) => {
      const linkpath = String(raw || '').split('|')[0].split('#')[0].trim();
      if (!linkpath) return null;
      const dest = this.app.metadataCache.getFirstLinkpathDest(linkpath, file.path);
      if (!dest) return null;
      try {
        return dataUriFromAbs(fullPath(dest.path), dest.extension);
      } catch (_) {
        return null;
      }
    };

    // Resolve whatever ends up in an <img src> to a data URI. Obsidian serves
    // local images as app://<vault-hash>/<absolute-path>?<ts> (NOT app://local/),
    // so parse the filesystem path out of the URL's pathname.
    const dataUriFromSrc = (src) => {
      if (!src) return null;
      if (src.startsWith('data:')) return src; // already inline
      if (/^https?:\/\//i.test(src)) return null; // external, leave as-is

      if (src.startsWith('app://') || src.startsWith('file://')) {
        let abs;
        try {
          abs = decodeURIComponent(new URL(src).pathname);
        } catch (_) {
          return null;
        }
        if (!path.isAbsolute(abs)) abs = '/' + abs;
        try {
          return dataUriFromAbs(abs, path.extname(abs).slice(1));
        } catch (_) {
          return null;
        }
      }

      // Relative markdown image (e.g. ![alt](Assets/pic.png)) -> resolve in vault.
      return dataUriFromLink(decodeURI(src.split('?')[0]));
    };

    // 1) Wiki embeds (![[image.png]]) that rendered as an .internal-embed span
    //    without a usable <img> inside. Inject one with the inlined image.
    container.querySelectorAll('.internal-embed[src]').forEach((span) => {
      if (span.querySelector('img')) return; // already has an image, handled below
      const raw = span.getAttribute('src') || '';
      const dataUri = dataUriFromLink(raw);
      if (!dataUri) return;
      const img = document.createElement('img');
      img.setAttribute('src', dataUri);
      const dim = raw.split('|')[1];
      const m = dim && dim.trim().match(/^(\d+)(?:x(\d+))?$/);
      if (m) {
        img.setAttribute('width', m[1]);
        if (m[2]) img.setAttribute('height', m[2]);
      }
      span.empty ? span.empty() : (span.innerHTML = '');
      span.classList.remove('is-loading');
      span.appendChild(img);
    });

    // 2) Every <img> (rendered images and any pre-existing embed images).
    container.querySelectorAll('img[src]').forEach((img) => {
      const dataUri = dataUriFromSrc(img.getAttribute('src') || '');
      if (dataUri) img.setAttribute('src', dataUri);
    });
  }
}

module.exports = DudePdfPlugin;
