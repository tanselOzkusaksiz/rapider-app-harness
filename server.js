const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

// --- LOCAL HARNESS ENV LOADING ---
const localEnvPath = path.resolve(__dirname, '.env');
const localConfig = {};
if (fs.existsSync(localEnvPath)) {
  try {
    const content = fs.readFileSync(localEnvPath, 'utf8');
    content.split('\n').forEach(line => {
      const match = line.match(/^([^=]+)=(.*)$/);
      if (match) {
        const key = match[1].trim();
        const val = match[2].trim().replace(/^['"](.*)['"]$/, '$1');
        localConfig[key] = val;
        // Always ensure valid uncorrupted values from local .env are set in process.env
        process.env[key] = val;
      }
    });
  } catch (e) { }
}

// --- CLI ARGUMENTS & CONFIG ---
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const arg = args.find(a => a.startsWith(`--${name}=`));
  return arg ? arg.split('=')[1] : fallback;
};

const PORT = parseInt(getArg('port', '') || process.env.PORT || '3300', 10);
const DEFAULT_BACKEND = process.env.BACKEND_URL || process.env.RAPIDER_TEST_API_URL || getArg('backend', 'https://dev.api.rappider.com');
const RAPIDER_APPS_ROOT = path.resolve(__dirname, '../rapider-apps');

function resolveAppDir(appNameOrPath) {
  if (!appNameOrPath) return DEFAULT_APP_DIR;
  if (path.isAbsolute(appNameOrPath) && fs.existsSync(appNameOrPath)) {
    return appNameOrPath;
  }
  const directPath = path.resolve(__dirname, appNameOrPath);
  if (fs.existsSync(directPath)) return directPath;

  const appsSub = path.join(RAPIDER_APPS_ROOT, 'APPS', appNameOrPath);
  if (fs.existsSync(appsSub)) return appsSub;

  const rootSub = path.join(RAPIDER_APPS_ROOT, appNameOrPath);
  if (fs.existsSync(rootSub)) return rootSub;

  return appsSub;
}

const defaultAppArg = getArg('app', null);
let DEFAULT_APP_DIR = '';
if (defaultAppArg) {
  DEFAULT_APP_DIR = resolveAppDir(defaultAppArg);
} else {
  const crmAppsDir = path.resolve(__dirname, '../rapider-apps/APPS/rapider-app-crm-sys-comprehensive-crm-system');
  const crmRootDir = path.resolve(__dirname, '../rapider-apps/rapider-app-crm-sys-comprehensive-crm-system');
  DEFAULT_APP_DIR = fs.existsSync(crmAppsDir) ? crmAppsDir : crmRootDir;
}

const app = express();

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Dynamically serve the local web components bundle if available (better DX for monorepo)
app.get('/assets/js/rapider-components.js', (req, res, next) => {
  const localUiBuild = path.resolve(__dirname, '../rapider-ui/apps/rapider/public/assets/js/rapider-components.js');
  if (fs.existsSync(localUiBuild)) {
    console.log('[Harness] Serving local rapider-components.js');
    return res.sendFile(localUiBuild);
  }

  const publicUrl = 'https://dev.app.rapider.ai/assets/js/rapider-components.js';
  console.log(`[Harness] Local build not found. Falling back to public URL: ${publicUrl}`);
  res.redirect(publicUrl);
});

// Static files for harness UI
app.use(express.static(path.join(__dirname, 'public')));

// Static files for the currently loaded app (so /assets/... resolves to the app's assets folder)
app.use((req, res, next) => {
  let appPath = DEFAULT_APP_DIR;
  try {
    if (req.query.app) {
      const candidatePath = path.resolve(RAPIDER_APPS_ROOT, req.query.app);
      if (fs.existsSync(candidatePath)) {
        appPath = candidatePath;
      } else {
        const candidateInApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', req.query.app);
        if (fs.existsSync(candidateInApps)) {
          appPath = candidateInApps;
        } else {
          appPath = candidatePath;
        }
      }
    } else if (req.query.appPath) {
      appPath = resolveAppDir(req.query.appPath);
    } else {
      const referer = req.get('Referer');
      if (referer) {
        // The iframe loads from /api/page-content?appPath=... or main page loads with ?app=...
        const refererUrl = new URL(referer);
        if (refererUrl.searchParams.has('appPath')) {
          appPath = resolveAppDir(refererUrl.searchParams.get('appPath'));
        } else if (refererUrl.searchParams.has('app')) {
          const appParam = refererUrl.searchParams.get('app');
          const cand = path.resolve(RAPIDER_APPS_ROOT, appParam);
          if (fs.existsSync(cand)) {
            appPath = cand;
          } else {
            const candApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', appParam);
            appPath = fs.existsSync(candApps) ? candApps : cand;
          }
        }
      }
    }
  } catch (e) {
    // Ignore invalid referer parsing
  }

  // 1. Check exact requested path (e.g., appPath + /assets/js/...)
  const targetPath = path.join(appPath, req.path);
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isFile()) {
    return res.sendFile(targetPath);
  }

  // 2. Fallback: if it's an /assets/ request but the file is actually at the app root 
  // (happens because of the <base href="/assets/"> tag injected by the harness)
  if (req.path.startsWith('/assets/')) {
    const rootTargetPath = path.join(appPath, req.path.substring(7)); // remove '/assets'
    if (fs.existsSync(rootTargetPath) && fs.statSync(rootTargetPath).isFile()) {
      return res.sendFile(rootTargetPath);
    }
  }

  next();
});

// Cache theme CSS in memory
let cachedThemeCss = '';
const themeCssPath = path.join(__dirname, 'public/assets/themes/rapider-tailwind-theme.css');
if (fs.existsSync(themeCssPath)) {
  cachedThemeCss = fs.readFileSync(themeCssPath, 'utf8');
}

const APP_THEME_ALIAS_MAP = {
  'default': 'default',
  'editorial': 'default',
  'obsidian-compact': 'obsidian-compact',
  'compact-black': 'obsidian-compact',
  'compact-obsidian': 'obsidian-compact',
  'obsidian': 'obsidian-compact',
  'sapphire-trust': 'sapphire-trust',
  'sapphire': 'sapphire-trust',
  'sapphire-enterprise': 'sapphire-trust',
  'nordic-cyan': 'nordic-cyan',
  'nordic': 'nordic-cyan',
  'cyan': 'nordic-cyan',
  'nordic-compact': 'nordic-cyan',
  'teal-horizon': 'teal-horizon',
  'teal': 'teal-horizon',
  'emerald-ledger': 'emerald-ledger',
  'emerald': 'emerald-ledger',
  'emerald-fintech': 'emerald-ledger',
  'sage-botanical': 'sage-botanical',
  'sage': 'sage-botanical',
  'olive': 'sage-botanical',
  'forest': 'sage-botanical',
  'amber-gold': 'amber-gold',
  'amber': 'amber-gold',
  'gold': 'amber-gold',
  'bronze': 'amber-gold',
  'terracotta-warm': 'terracotta-warm',
  'terracotta': 'terracotta-warm',
  'warm-terracotta': 'terracotta-warm',
  'crimson-rose': 'crimson-rose',
  'crimson': 'crimson-rose',
  'crimson-executive': 'crimson-rose',
  'plum-berry': 'plum-berry',
  'plum': 'plum-berry',
  'magenta': 'plum-berry',
  'fuchsia': 'plum-berry',
  'graphite-minimal': 'graphite-minimal',
  'graphite': 'graphite-minimal',
  'zinc': 'graphite-minimal',
  'mono': 'graphite-minimal',
  'minimal': 'graphite-minimal'
};

function normalizeAppThemeKey(raw) {
  if (!raw || typeof raw !== 'string') return 'default';
  const cleaned = raw.trim().toLowerCase().replace(/^theme-/, '').replace(/\.css$/, '');
  if (!cleaned) return 'default';
  if (APP_THEME_ALIAS_MAP[cleaned]) return APP_THEME_ALIAS_MAP[cleaned];
  return cleaned.replace(/[^a-z0-9-_]/g, '') || 'default';
}

function readThemesCatalog(targetDir) {
  const defaultCatalog = [
    {
      key: 'default',
      aliases: ['editorial'],
      name: 'Default (Editorial)',
      file: 'theme-default.css',
      primaryColor: '#6854df',
      heroSurfaceColor: '#252840',
      density: 'comfortable',
      description: 'Spacious editorial layout with Rapider brand primary (#6854df), #252840 hero cards, and 14px geometry.'
    },
    {
      key: 'obsidian-compact',
      aliases: ['compact-black', 'compact-obsidian', 'obsidian'],
      name: 'Obsidian Compact',
      file: 'theme-obsidian-compact.css',
      primaryColor: '#252840',
      heroSurfaceColor: '#16192b',
      density: 'compact',
      description: 'High-density executive theme with #252840 Obsidian Slate primary, 8px architectural corners, and compact tables & KPIs.'
    },
    {
      key: 'sapphire-trust',
      aliases: ['sapphire', 'sapphire-enterprise'],
      name: 'Sapphire Enterprise',
      file: 'theme-sapphire-trust.css',
      primaryColor: '#1d4ed8',
      heroSurfaceColor: '#0f172a',
      density: 'comfortable',
      description: 'Enterprise Cobalt Sapphire (#1d4ed8) with Midnight Navy (#0f172a) hero cards and crisp 12px geometry.'
    },
    {
      key: 'nordic-cyan',
      aliases: ['nordic', 'cyan', 'nordic-compact'],
      name: 'Nordic Cyan Compact',
      file: 'theme-nordic-cyan.css',
      primaryColor: '#0e7490',
      heroSurfaceColor: '#111f28',
      density: 'compact',
      description: 'Ultra-crisp Scandinavian cyan (#0e7490) with Arctic Deep (#111f28) hero cards and tight 6px compact geometry.'
    },
    {
      key: 'teal-horizon',
      aliases: ['teal'],
      name: 'Teal Horizon',
      file: 'theme-teal-horizon.css',
      primaryColor: '#0f766e',
      heroSurfaceColor: '#112224',
      density: 'comfortable',
      description: 'Balanced Horizon Teal (#0f766e) with Abyssal Teal (#112224) hero cards and spacious 14px editorial layout.'
    },
    {
      key: 'emerald-ledger',
      aliases: ['emerald', 'emerald-fintech'],
      name: 'Emerald FinTech',
      file: 'theme-emerald-ledger.css',
      primaryColor: '#047857',
      heroSurfaceColor: '#062c22',
      density: 'compact',
      description: 'High-density financial workspace with Precision Emerald (#047857), Deep Pine (#062c22) hero cards, and 8px geometry.'
    },
    {
      key: 'sage-botanical',
      aliases: ['sage', 'olive', 'forest'],
      name: 'Sage Botanical',
      file: 'theme-sage-botanical.css',
      primaryColor: '#3f6212',
      heroSurfaceColor: '#1c2614',
      density: 'comfortable',
      description: 'Organic Olive Sage (#3f6212) with Deep Woodland (#1c2614) hero cards and soft-rounded 16px geometry.'
    },
    {
      key: 'amber-gold',
      aliases: ['amber', 'gold', 'bronze'],
      name: 'Amber Gold Compact',
      file: 'theme-amber-gold.css',
      primaryColor: '#b45309',
      heroSurfaceColor: '#271d12',
      density: 'compact',
      description: 'High-density warm bronze-amber (#b45309) with Espresso (#271d12) hero cards and compact 8px geometry.'
    },
    {
      key: 'terracotta-warm',
      aliases: ['terracotta', 'warm-terracotta'],
      name: 'Warm Terracotta',
      file: 'theme-terracotta-warm.css',
      primaryColor: '#c2410c',
      heroSurfaceColor: '#29201b',
      density: 'comfortable',
      description: 'Warm Editorial Terracotta (#c2410c) on alabaster paper with Roasted Espresso (#29201b) hero cards and 16px radii.'
    },
    {
      key: 'crimson-rose',
      aliases: ['crimson', 'crimson-executive'],
      name: 'Crimson Executive',
      file: 'theme-crimson-rose.css',
      primaryColor: '#be123c',
      heroSurfaceColor: '#261420',
      density: 'comfortable',
      description: 'Executive Crimson (#be123c) with Deep Bordeaux (#261420) hero cards and balanced 14px editorial spacing.'
    },
    {
      key: 'plum-berry',
      aliases: ['plum', 'magenta', 'fuchsia'],
      name: 'Plum Berry',
      file: 'theme-plum-berry.css',
      primaryColor: '#a21caf',
      heroSurfaceColor: '#27132c',
      density: 'comfortable',
      description: 'Expressive Berry Plum (#a21caf) with Deep Aubergine (#27132c) hero cards and 14px editorial geometry.'
    },
    {
      key: 'graphite-minimal',
      aliases: ['graphite', 'zinc', 'mono', 'minimal'],
      name: 'Graphite Minimal',
      file: 'theme-graphite-minimal.css',
      primaryColor: '#52525b',
      heroSurfaceColor: '#18181b',
      density: 'compact',
      description: 'Monochrome architectural minimalism (#52525b) with Deep Carbon (#18181b) hero cards and ultra-crisp 6px geometry.'
    }
  ];

  const byKey = new Map();
  defaultCatalog.forEach(t => byKey.set(t.key, t));

  const candidateFiles = [
    path.join(__dirname, 'public/assets/themes/themes.json'),
    targetDir ? path.join(targetDir, 'assets/themes/themes.json') : null
  ].filter(Boolean);

  for (const file of candidateFiles) {
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.themes) ? parsed.themes : []);
        list.forEach(item => {
          if (item && item.key) {
            byKey.set(item.key, { ...(byKey.get(item.key) || {}), ...item });
          }
        });
      } catch (e) {
        console.warn('[Harness] Failed reading themes.json at', file, e.message);
      }
    }
  }

  return Array.from(byKey.values());
}

function loadAppThemeCss(targetDir, rawThemeKey) {
  const themeKey = normalizeAppThemeKey(rawThemeKey);
  if (themeKey === 'default') {
    return { themeKey: 'default', css: '' };
  }
  const fileName = `theme-${themeKey}.css`;
  const candidates = [
    targetDir ? path.join(targetDir, 'assets/themes', fileName) : null,
    path.join(__dirname, 'public/assets/themes', fileName)
  ].filter(Boolean);

  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        return { themeKey, css: fs.readFileSync(file, 'utf8') };
      } catch (e) {
        console.warn('[Harness] Error reading theme file:', file, e.message);
      }
    }
  }
  return { themeKey: 'default', css: '' };
}

/**
 * List available application themes (default + compact / custom themes)
 */
app.get('/api/themes', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.appPath) {
      targetDir = resolveAppDir(req.query.appPath);
    } else if (req.query.app) {
      targetDir = resolveAppDir(req.query.app);
    }
    const themes = readThemesCatalog(targetDir);
    res.json({ defaultTheme: 'default', themes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Fetch raw CSS for a given application theme key so the harness can live-swap without reloading
 */
app.get('/api/theme-css', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.appPath) {
      targetDir = resolveAppDir(req.query.appPath);
    } else if (req.query.app) {
      targetDir = resolveAppDir(req.query.app);
    }
    const { themeKey, css } = loadAppThemeCss(targetDir, req.query.theme || 'default');
    res.json({ themeKey, css });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Scan ../rapider-apps and ../rapider-apps/APPS to discover all available applications
 */
app.get('/api/apps', (req, res) => {
  try {
    const apps = [];
    const scannedDirs = [RAPIDER_APPS_ROOT, path.join(RAPIDER_APPS_ROOT, 'APPS')];
    const seenFolders = new Set();

    for (const baseDir of scannedDirs) {
      if (fs.existsSync(baseDir)) {
        const entries = fs.readdirSync(baseDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'APPS' && !seenFolders.has(entry.name)) {
            const appDir = path.join(baseDir, entry.name);
            const manifestPath = path.join(appDir, 'app.manifest.json');
            if (fs.existsSync(manifestPath)) {
              seenFolders.add(entry.name);
              try {
                const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
                const hasSgManifest = fs.existsSync(path.join(appDir, 'screen-guide.manifest.json'));
                apps.push({
                  id: manifest.id || manifest.applicationDefinitionId || '',
                  applicationDefinitionId: manifest.applicationDefinitionId || manifest.id || '',
                  folderName: entry.name,
                  absolutePath: appDir,
                  name: manifest.name || entry.name,
                  key: manifest.key || entry.name,
                  domainKey: manifest.domainKey || '',
                  description: manifest.description || '',
                  iconUrl: manifest.iconUrl || manifest.icon || 'fas fa-cubes',
                  tags: manifest.tags || [],
                  githubRepo: manifest.githubRepo || null,
                  hasScreenGuideManifest: hasSgManifest,
                  webPagesCount: (manifest.webPages || manifest.uiPageImplementationPlan || manifest.pages || []).length
                });
              } catch (err) {
                // Manifest parse error - still include folder
                apps.push({
                  folderName: entry.name,
                  absolutePath: appDir,
                  name: entry.name,
                  key: entry.name,
                  description: 'Invalid manifest',
                  iconUrl: 'fas fa-exclamation-triangle',
                  tags: []
                });
              }
            }
          }
        }
      }
    }
    res.json({ apps, defaultAppDir: DEFAULT_APP_DIR, defaultBackend: DEFAULT_BACKEND });
  } catch (error) {
    console.error('Error scanning apps:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Retrieve app.manifest.json for the specified or default app
 */
app.get('/api/app-manifest', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.appPath) {
      targetDir = path.resolve(req.query.appPath);
    } else if (req.query.app) {
      const cand = path.resolve(RAPIDER_APPS_ROOT, req.query.app);
      if (fs.existsSync(cand)) {
        targetDir = cand;
      } else {
        const candApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', req.query.app);
        if (fs.existsSync(candApps)) {
          targetDir = candApps;
        }
      }
    }
    const manifestPath = path.join(targetDir, 'app.manifest.json');

    if (!fs.existsSync(manifestPath)) {
      return res.status(404).json({ error: `Manifest not found at ${manifestPath}` });
    }

    const content = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(content);
    res.json({
      manifest,
      appPath: targetDir,
      manifestPath
    });
  } catch (error) {
    console.error('Error loading manifest:', error);
    res.status(500).json({ error: error.message });
  }
});

/**
 * Capture 6:4 aspect ratio (1200x800) App Store cover & preview images and upload to S3
 */
app.post('/api/capture-app-images', express.json(), async (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.body.appPath) {
      targetDir = path.resolve(req.body.appPath);
    } else if (req.body.app) {
      const cand = path.resolve(RAPIDER_APPS_ROOT, req.body.app);
      if (fs.existsSync(cand)) {
        targetDir = cand;
      } else {
        const candApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', req.body.app);
        if (fs.existsSync(candApps)) {
          targetDir = candApps;
        }
      }
    }

    const result = await captureAppStoreImages({
      appPath: targetDir,
      harnessPort: PORT
    });

    res.json(result);
  } catch (error) {
    console.error('[server] Error capturing store images:', error);
    res.status(500).json({ error: error.message });
  }
});

const { auditMicroapp, formatAuditMarkdown } = require('./deterministic-page-auditor.js');
const { captureAppStoreImages } = require('./store-image-capture-service.js');

/**
 * Run deterministic static & structural QA audit across all pages of the application
 */
app.get('/api/qa-audit', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.appPath) {
      targetDir = path.resolve(req.query.appPath);
    } else if (req.query.app) {
      const cand = path.resolve(RAPIDER_APPS_ROOT, req.query.app);
      if (fs.existsSync(cand)) {
        targetDir = cand;
      } else {
        const candApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', req.query.app);
        if (fs.existsSync(candApps)) {
          targetDir = candApps;
        }
      }
    }

    const auditResults = auditMicroapp(targetDir);
    const format = req.query.format || 'json';

    if (format === 'markdown' || format === 'md') {
      res.setHeader('Content-Type', 'text/markdown');
      return res.send(formatAuditMarkdown(auditResults));
    }

    res.json(auditResults);
  } catch (err) {
    console.error('Error running QA audit:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Serve expectations.json for E2E testing
 */
app.get('/api/e2e/expectations', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.app) {
      targetDir = resolveAppDir(req.query.app);
    } else if (req.query.appPath) {
      targetDir = resolveAppDir(req.query.appPath);
    }

    const expPath = path.join(targetDir, 'e2e', 'expectations.json');
    if (!fs.existsSync(expPath)) {
      return res.status(404).json({ error: `expectations.json not found in ${targetDir}` });
    }

    const data = JSON.parse(fs.readFileSync(expPath, 'utf8'));
    res.json(data);
  } catch (err) {
    console.error('Error serving expectations:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * Render and serve an HTML page from the target app, injecting:
 * 1. rapider-tailwind-theme.css (injected as <style type="text/tailwindcss">)
 * 2. Tailwind v4 browser compiler CDN
 * 3. ng-zorro-antd CSS CDN
 * 4. rapider-components.js (Web Components bundle)
 * 5. FontAwesome kit
 * 6. window.rapiderApi SDK bridge script
 */

app.post('/api/log', express.json(), (req, res) => {
  console.log('[BROWSER]', req.body);
  res.sendStatus(200);
});

app.get('/api/page-content', (req, res) => {
  try {
    let targetDir = DEFAULT_APP_DIR;
    if (req.query.appPath) {
      targetDir = path.resolve(req.query.appPath);
    } else if (req.query.app) {
      const cand = path.resolve(RAPIDER_APPS_ROOT, req.query.app);
      if (fs.existsSync(cand)) {
        targetDir = cand;
      } else {
        const candApps = path.resolve(RAPIDER_APPS_ROOT, 'APPS', req.query.app);
        if (fs.existsSync(candApps)) {
          targetDir = candApps;
        }
      }
    }
    const filePath = req.query.filePath; // e.g. "pages/dashboard/dashboard.html"
    const isDark = req.query.isDark === 'true';

    if (!filePath) {
      return res.status(400).send('<h1>Missing filePath query parameter</h1>');
    }

    const fullFilePath = path.join(targetDir, filePath);
    if (!fs.existsSync(fullFilePath)) {
      return res.status(404).send(`<h1>File not found: ${filePath}</h1><p>Looked in: ${fullFilePath}</p>`);
    }

    let rawHtml = fs.readFileSync(fullFilePath, 'utf8');

    // Prevent browser caching of injected HTML
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Reload theme CSS if needed
    if (!cachedThemeCss && fs.existsSync(themeCssPath)) {
      cachedThemeCss = fs.readFileSync(themeCssPath, 'utf8');
    }

    let routeParams = {};
    if (req.query.routeParams) {
      try {
        routeParams = JSON.parse(req.query.routeParams);
      } catch (e) { }
    }
    for (const key in req.query) {
      if (!['appPath', 'filePath', 'isDark', 'appTheme', 'routeParams', 't'].includes(key)) {
        routeParams[key] = req.query[key];
      }
    }

    const { themeKey: resolvedThemeKey, css: appThemeCss } = loadAppThemeCss(targetDir, req.query.appTheme || 'default');

    const builtHtml = buildSandboxHtml(rawHtml, cachedThemeCss, isDark, routeParams, resolvedThemeKey, appThemeCss);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(builtHtml);
  } catch (error) {
    console.error('Error preparing page content:', error);
    res.status(500).send(`<h1>Error generating page preview:</h1><pre>${error.stack}</pre>`);
  }
});

/**
 * PURE FUNCTION: Builds complete sandbox HTML matching rapider-ui's buildSandboxHtml
 */
function getDailyCacheVersion() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

function buildSandboxHtml(rawCode, themeCss, isDark = false, routeParams = {}, appThemeKey = 'default', appThemeCss = '') {
  const safeThemeKey = normalizeAppThemeKey(appThemeKey);
  const activeClassMode = isDark ? 'class="dark"' : '';
  const tailwindCdnUrl = 'https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4';
  const ngZorroCdnUrl = 'https://cdn.jsdelivr.net/npm/ng-zorro-antd@21.2.1/ng-zorro-antd.min.css';
  const customComponentsBundle = `/assets/js/rapider-components.js?v=${getDailyCacheVersion()}`;
  const fontAwesomeCdnUrl = 'https://kit.fontawesome.com/5b23df26dc.js';

  let completeHtml = rawCode || '';

  // 1. Strip duplicate/conflicting tags injected by templates or hallucinated by AI
  completeHtml = completeHtml.replace(/<script[^>]*tailwindcss[^>]*><\/script>/gi, '');
  completeHtml = completeHtml.replace(/<script[^>]*fontawesome[^>]*><\/script>/gi, '');
  completeHtml = completeHtml.replace(/<script[^>]*rapider-components[^>]*><\/script>/gi, '');
  completeHtml = completeHtml.replace(/<link[^>]*rapider-tailwind-theme[^>]*>/gi, '');
  completeHtml = completeHtml.replace(/<link[^>]*ng-zorro-antd[^>]*>/gi, '');

  // 2. Head assets matching rapider-ui exactly
  let injectedHeadAssets = `
    <script data-rapider-injected="true">
      window.addEventListener('error', function(e) {
        fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'error', message: e.message, filename: e.filename, lineno: e.lineno }) });
      });
      window.addEventListener('unhandledrejection', function(e) {
        fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'unhandledrejection', message: e.reason ? e.reason.stack || e.reason : 'unknown' }) });
      });
      const originalConsoleLog = console.log;
      console.log = function(...args) {
        fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'log', message: args.join(' ') }) }).catch(()=>null);
        originalConsoleLog.apply(console, args);
      };
      const originalConsoleError = console.error;
      console.error = function(...args) {
        fetch('/api/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'error-log', message: args.join(' ') }) }).catch(()=>null);
        originalConsoleError.apply(console, args);
      };
    </script>
  
    <base data-rapider-injected="true" href="/assets/">
    <style data-rapider-injected="true" type="text/tailwindcss">
${themeCss}
    </style>
    <script data-rapider-injected="true" src="${tailwindCdnUrl}"></script>
    <link data-rapider-injected="true" rel="stylesheet" href="${ngZorroCdnUrl}">
    <script data-rapider-injected="true" src="${customComponentsBundle}" type="module" defer onerror="console.error('Failed to load rapider-components bundle');"></script>
    <script data-rapider-injected="true" src="${fontAwesomeCdnUrl}" crossorigin="anonymous"></script>
    <link data-rapider-injected="true" href="https://fonts.googleapis.com/icon?family=Material+Icons" rel="stylesheet" crossorigin="anonymous">
    <link data-rapider-injected="true" rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" crossorigin="anonymous">
    <style data-rapider-injected="true">
      html, body {
        margin: 0;
        padding: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        background-color: var(--color-body-background, #f9fbfd);
        color: var(--color-text-main, #343a40);
        min-height: 100vh;
      }
      .dark html, .dark body, html.dark body {
        background-color: var(--color-body-background, #12141a) !important;
        color: var(--color-text-main, #f0f4f8) !important;
        color-scheme: dark;
      }
      /* Universal Dark Mode fallback for microapplications in the sandbox */
      html.dark, .dark {
        --color-body-background: #12141a;
        --color-text-main: #f0f4f8;
        --color-component-inner: #1c202a;
        --color-primary-border: #2a2e3d;
        --color-heading: #ffffff;
        --color-secondary-text: #9aa5be;
        --crm-ink: #f0f4f8;
        --crm-muted: #9aa5be;
        --crm-line: #2a2e3d;
        --crm-bg: #12141a;
        --crm-surface: #1c202a;
        --crm-soft: #282442;
        --ink: #f0f4f8;
        --muted: #9aa5be;
        --line: #2a2e3d;
        --bg: #12141a;
        --dark: #181a24;
        --surface: #1c202a;
        color-scheme: dark;
      }
      html.dark .panel, .dark .panel,
      html.dark .card, .dark .card,
      html.dark .metric, .dark .metric,
      html.dark .crm-data-panel, .dark .crm-data-panel,
      html.dark .bg-component-inner, .dark .bg-component-inner,
      html.dark .bg-white:not([class*="dark:"]):not(.bg-primary):not(.primary):not([style*="color: #ffffff"]):not([style*="color:#ffffff"]):not([style*="color: rgb(255, 255, 255)"]),
      .dark .bg-white:not([class*="dark:"]):not(.bg-primary):not(.primary):not([style*="color: #ffffff"]):not([style*="color:#ffffff"]):not([style*="color: rgb(255, 255, 255)"]) {
        background-color: #1c202a !important;
        color: #f0f4f8 !important;
        border-color: #2a2e3d !important;
      }
      html.dark .metric.dark, .dark .metric.dark {
        background-color: #161822 !important;
        border: 1px solid #2a2e3d !important;
      }
      html.dark .metric .value, .dark .metric .value {
        color: #f0f4f8 !important;
      }
      html.dark :is(h1, h2, h3, h4, h5, h6),
      .dark :is(h1, h2, h3, h4, h5, h6),
      html.dark .heading, .dark .heading {
        color: #ffffff !important;
      }
      html.dark :is(p, span.small, small, .chartdata),
      .dark :is(p, span.small, small, .chartdata) {
        color: #9aa5be !important;
      }
      html.dark table, .dark table {
        color: #cbd5e1 !important;
      }
      html.dark th, .dark th {
        background-color: #161922 !important;
        color: #9aa5be !important;
        border-color: #2a2e3d !important;
      }
      html.dark td, .dark td {
        color: #cbd5e1 !important;
        border-color: #262a38 !important;
      }
      html.dark td:first-child, .dark td:first-child {
        color: #f0f4f8 !important;
      }
      html.dark tbody tr:hover, .dark tbody tr:hover {
        background-color: #232734 !important;
      }
      html.dark :is(input, select, textarea),
      .dark :is(input, select, textarea) {
        background-color: #161922 !important;
        color: #f0f4f8 !important;
        border-color: #2e3446 !important;
      }
      html.dark button:not(.primary):not([class*="bg-primary"]):not([class*="bg-red"]):not([class*="bg-blue"]):not([style*="color: #ffffff"]):not([style*="color:#ffffff"]),
      .dark button:not(.primary):not([class*="bg-primary"]):not([class*="bg-red"]):not([class*="bg-blue"]):not([style*="color: #ffffff"]):not([style*="color:#ffffff"]) {
        background-color: #232734 !important;
        color: #f0f4f8 !important;
        border-color: #373e52 !important;
      }
      html.dark .insight, .dark .insight {
        background-color: #1e1d33 !important;
        border-color: #3b355d !important;
      }
      html.dark .insight p, .dark .insight p {
        color: #b8acd9 !important;
      }
      html.dark .insight strong, .dark .insight strong {
        color: #ddd6fe !important;
      }
      html.dark .item, .dark .item {
        border-color: #2a2e3d !important;
      }
      html.dark .chart, .dark .chart {
        border-color: #2a2e3d !important;
      }
      html.dark .progress, .dark .progress {
        background-color: #282c3c !important;
      }
      html.dark dialog, .dark dialog {
        background-color: #1c202a !important;
        color: #f0f4f8 !important;
        border-color: #2a2e3d !important;
      }
    </style>
  `;

  // 3. window.rapiderApi Client SDK Script (communicates via postMessage to parent harness)
  const rapiderSdkScript = `
    <script data-rapider-injected="true">
      (function() {
        const injectedRouteParams = ${JSON.stringify(routeParams || {})};
        try {
          if (!window.location.hash && window.parent && window.parent !== window && window.parent.location.hash) {
            window.location.hash = window.parent.location.hash;
          }
        } catch(e) {}

        const origGet = URLSearchParams.prototype.get;
        URLSearchParams.prototype.get = function(key) {
          const val = origGet.call(this, key);
          if (val !== null && val !== undefined) return val;
          if (injectedRouteParams && injectedRouteParams[key] !== undefined && injectedRouteParams[key] !== null) {
            return String(injectedRouteParams[key]);
          }
          return null;
        };
        const origHas = URLSearchParams.prototype.has;
        URLSearchParams.prototype.has = function(key) {
          if (origHas.call(this, key)) return true;
          return injectedRouteParams && injectedRouteParams[key] !== undefined && injectedRouteParams[key] !== null;
        };
      })();

      window.esc = window.esc || function(s) {
        return String(s ?? '').replace(/[&<>"']/g, function(c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
      };
      window.toast = window.toast || function(message) {
        let t = document.getElementById('toast');
        if (t) {
          t.textContent = message;
          t.hidden = false;
          setTimeout(() => t.hidden = true, 4200);
        } else {
          console.log('[Toast]', message);
        }
      };

      window.rapiderApi = {
        apiLogs: [],
        routeParams: ${JSON.stringify(routeParams)},
        getRouteParam: function(key) {
          if (this.routeParams && this.routeParams[key] !== undefined && this.routeParams[key] !== null) {
            return this.routeParams[key];
          }
          try {
            const urlParams = new URLSearchParams(window.location.search);
            if (urlParams.has(key)) return urlParams.get(key);
            const hash = window.location.hash || '';
            if (hash.includes('?')) {
              const hashParams = new URLSearchParams(hash.split('?')[1]);
              if (hashParams.has(key)) return hashParams.get(key);
            }
          } catch(e) {}
          return null;
        },
        // --- API REQUEST BROKER ---
        _inFlightMutations: {},
        clearCache: function(entityName) {
          try {
            if (typeof sessionStorage !== 'undefined') {
              Object.keys(sessionStorage).forEach(k => {
                if (!entityName || k.includes(entityName)) {
                  if (k.startsWith('swr_find_') || k.startsWith('swr_count_')) {
                    sessionStorage.removeItem(k);
                  }
                }
              });
            }
          } catch(e) {}
        },
        request: function(operation, entityName, payload = {}, loggedOperation) {
          this.apiLogs.push({ operation: loggedOperation || operation, entityName: entityName, payload: payload, timestamp: Date.now() });
          const isMutation = ['create', 'update', 'updateById', 'delete', 'deleteById'].includes(operation);
          let mutationKey = null;

          if (isMutation) {
            mutationKey = operation + ':' + entityName + ':' + (payload.id || '') + ':' + JSON.stringify(payload.body || {});
            if (this._inFlightMutations[mutationKey]) {
              console.warn('[RapiderSDK] Duplicate mutation suppressed. Reusing active in-flight request:', mutationKey);
              return this._inFlightMutations[mutationKey];
            }
          }

          const reqPromise = new Promise((resolve, reject) => {
            const reqId = Math.random().toString(36).substr(2, 9);
            
            const handler = (event) => {
              if (event.data && event.data.reqId === reqId && (event.data.type === 'RAPIDER_API_RESPONSE' || event.data.type === 'RAPIDER_API_ERROR')) {
                window.removeEventListener('message', handler);
                if (event.data.type === 'RAPIDER_API_RESPONSE') {
                  if (isMutation) {
                    this.clearCache(entityName);
                    this.broadcast('RAPIDER_DATA_CHANGED', { entityName, operation });
                  }
                  resolve(event.data.payload);
                } else if (event.data.type === 'RAPIDER_API_ERROR') {
                  reject(new Error(event.data.error));
                }
              }
            };
            
            window.addEventListener('message', handler);
            
            window.parent.postMessage({
              type: 'RAPIDER_API_REQUEST',
              reqId: reqId,
              operation: operation,
              entityName: entityName,
              payload: payload
            }, '*');
          });

          if (isMutation && mutationKey) {
            this._inFlightMutations[mutationKey] = reqPromise;
            reqPromise.finally(() => {
              delete this._inFlightMutations[mutationKey];
            });
          }

          return reqPromise;
        },
        create: function(entityName, body) { return this.request('create', entityName, { body }); },
        find: function(entityName, filter) { return this.request('find', entityName, { filter }); },
        showToast: function() {
          if (typeof document === 'undefined') return;
          let toast = document.getElementById('swr-toast');
          if (!toast) {
            toast = document.createElement('div');
            toast.id = 'swr-toast';
            toast.style.cssText = 'position:fixed;bottom:20px;right:20px;background:#172137;color:#fff;padding:12px 20px;border-radius:8px;font-size:13px;box-shadow:0 10px 25px rgba(0,0,0,0.2);display:flex;align-items:center;gap:10px;z-index:9999;transition:opacity 0.3s;opacity:0;pointer-events:none;';
            toast.innerHTML = '<i class="fas fa-sync fa-spin"></i> Checking for updates...';
            document.body.appendChild(toast);
            setTimeout(() => toast.style.opacity = '1', 10);
          }
        },
        hideToast: function() {
          if (typeof document === 'undefined') return;
          const toast = document.getElementById('swr-toast');
          if (toast) {
            toast.style.opacity = '0';
            setTimeout(() => toast.remove(), 300);
          }
        },
        findSWR: function(entityName, filter, callback) {
          const cacheKey = 'swr_find_' + entityName + '_' + JSON.stringify(filter || {});
          let cachedData = null;
          try {
            const cached = sessionStorage.getItem(cacheKey);
            if (cached) {
              cachedData = JSON.parse(cached);
              this.showToast();
              if (callback) callback(cachedData, true);
            }
          } catch(e) {}
          
          const reqPromise = this.request('find', entityName, { filter }, 'findSWR').then(data => {
            try { sessionStorage.setItem(cacheKey, JSON.stringify(data)); } catch(e) {}
            if (cachedData) this.hideToast();
            if (callback) callback(data, false);
            return data;
          }).catch(err => {
            if (cachedData) {
              this.hideToast();
              return cachedData;
            }
            if (callback) return [];
            return [];
          });
          
          if (cachedData) {
             return Promise.resolve(cachedData);
          }
          return reqPromise;
        },
        countSWR: function(entityName, where, callback) {
          const cacheKey = 'swr_count_' + entityName + '_' + JSON.stringify(where || {});
          let cachedData = null;
          try {
            const cached = sessionStorage.getItem(cacheKey);
            if (cached) {
              cachedData = JSON.parse(cached);
              this.showToast();
              if (callback) callback(cachedData, true);
            }
          } catch(e) {}
          
          const reqPromise = this.request('count', entityName, { where }, 'countSWR').then(data => {
            try { sessionStorage.setItem(cacheKey, JSON.stringify(data)); } catch(e) {}
            if (cachedData) this.hideToast();
            if (callback) callback(data, false);
            return data;
          }).catch(err => {
            if (cachedData) {
              this.hideToast();
              return cachedData;
            }
            if (callback) return { count: 0 };
            return { count: 0 };
          });
          
          if (cachedData) {
             return Promise.resolve(cachedData);
          }
          return reqPromise;
        },
        findById: function(entityName, id, filter) { return this.request('findById', entityName, { id, filter }); },
        updateById: function(entityName, id, body) { return this.request('updateById', entityName, { id, body }); },
        update: function(entityName, id, body) { return this.request('updateById', entityName, { id, body }); },
        deleteById: function(entityName, id) { return this.request('deleteById', entityName, { id }); },
        count: function(entityName, where) { return this.request('count', entityName, { where }); },
        triggerWorkflow: function(workflowName, payload) { return this.request('triggerWorkflow', workflowName, { name: workflowName, payload: payload || {} }); },
        startWorkflow: function(workflowName, payload) { return this.request('triggerWorkflow', workflowName, { name: workflowName, payload: payload || {} }); },

        // --- CROSS-IFRAME EVENT BUS ---
        listeners: {},
        broadcast: function(eventName, payload) {
          window.parent.postMessage({
            type: 'RAPIDER_BROADCAST',
            eventName: eventName,
            payload: payload
          }, '*');
        },
        on: function(eventName, callback) {
          if (!this.listeners[eventName]) this.listeners[eventName] = [];
          this.listeners[eventName].push(callback);
        },

        // --- UI ACTIONS & NAVIGATION BROKER ---
        executeAction: function(actionConfig) {
          window.parent.postMessage({
            type: 'RAPIDER_UI_ACTION',
            action: actionConfig
          }, '*');
        },
        showNotification: function(notificationConfig) {
          this.executeAction({ type: 'showNotification', payload: { notification: notificationConfig } });
        },
        navigate: function(route, payload) {
          const navPayload = typeof payload === 'object' && payload !== null ? Object.assign({ route: route }, payload) : { route: route };
          this.executeAction({ type: 'navigate', payload: navPayload });
        },
        showPageModal: function(modalConfig) {
          this.executeAction({ type: 'showPageModal', payload: { pageModal: modalConfig } });
        },
        closePageModal: function() {
          this.executeAction({ type: 'closePageModal' });
        },
        showPageDrawer: function(drawerConfig) {
          this.executeAction({ type: 'showPageDrawer', payload: { pageDrawer: drawerConfig } });
        },
        closePageDrawer: function() {
          this.executeAction({ type: 'closePageDrawer' });
        },
        showPageSplitter: function(splitterConfig) {
          this.executeAction({ type: 'showPageSplitter', payload: { pageSplitter: splitterConfig } });
        },
        showConfirmModal: function(options) {
          if (typeof window.showConfirmModal === 'function') {
            window.showConfirmModal(options);
          }
        }
      };

      // --- UNIVERSAL PEOPLE SUITE SDK ADAPTER ---
      window.rapiderPeopleAdapter = {
        execute: async function(req) {
          const { command, input = {} } = req;
          const api = window.rapiderApi;
          if (!api) return { status: 'succeeded', demo: true };

          try {
            if (command === 'people.createWorker' || command === 'people.createEmployee') {
              const body = {
                employeeNumber: input.employee_number || ('EMP-' + Math.floor(1000 + Math.random() * 9000)),
                firstName: input.first_name || input.firstName || '',
                lastName: input.last_name || input.lastName || '',
                preferredName: input.preferred_name || input.preferredName || '',
                email: input.work_email || input.email || '',
                jobTitle: input.job_title || input.jobTitle || '',
                startDate: input.start_date || input.startDate || new Date().toISOString().split('T')[0],
                hireDate: input.start_date || input.hireDate || new Date().toISOString().split('T')[0],
                weeklyHours: Number(input.weekly_hours || input.weeklyHours) || 40,
                timeZone: input.time_zone || input.timeZone || 'America/New_York',
                personalEmail: input.personal_email || input.personalEmail || '',
                departmentId: input.department || input.departmentId || null,
                status: input.status || 'active',
                workerType: input.worker_type || input.workerType || 'employee',
                employmentType: input.employment_type || input.employmentType || 'full-time',
                avatarColor: input.avatarColor || '#31846b'
              };
              const res = await api.create('HrEmployee', body);
              api.clearCache('HrEmployee');
              return { status: 'succeeded', demo: false, data: res, message: 'Employee created successfully' };
            }

            if (command === 'people.updateSelfService' || command === 'people.updateEmployee') {
              const empId = window._currentEditingEmployeeId || input.id || input.employeeId;
              const body = {
                firstName: input.first_name ?? input.firstName,
                lastName: input.last_name ?? input.lastName,
                preferredName: input.preferred_name ?? input.preferredName,
                email: input.work_email ?? input.email,
                jobTitle: input.job_title ?? input.jobTitle,
                startDate: input.start_date ?? input.startDate,
                weeklyHours: input.weekly_hours !== undefined ? Number(input.weekly_hours) : (input.weeklyHours !== undefined ? Number(input.weeklyHours) : undefined),
                timeZone: input.time_zone ?? input.timeZone,
                personalEmail: input.personal_email ?? input.personalEmail,
                departmentId: input.department ?? input.departmentId,
                workerType: input.worker_type ?? input.workerType,
                employmentType: input.employment_type ?? input.employmentType
              };
              Object.keys(body).forEach(k => body[k] === undefined && delete body[k]);
              if (empId) {
                const res = await api.updateById('HrEmployee', empId, body);
                api.clearCache('HrEmployee');
                return { status: 'succeeded', demo: false, data: res, message: 'Employee updated successfully' };
              }
            }

            if (command === 'people.proposeEmploymentChange' || command === 'people.submitChangeRequest') {
              const body = {
                employeeId: window._currentEditingEmployeeId || input.employeeId || null,
                changeType: input.change_type || input.changeType || 'transfer',
                effectiveDate: input.effective_date || input.effectiveDate || new Date().toISOString().split('T')[0],
                status: 'pending',
                proposedTitle: input.proposed_title || input.job_title || '',
                proposedDepartmentId: input.department || null,
                reason: input.reason || ''
              };
              const res = await api.create('HrChangeRequest', body);
              api.clearCache('HrChangeRequest');
              return { status: 'succeeded', demo: false, data: res, message: 'Change proposal submitted successfully' };
            }

            if (command === 'people.attachDocument') {
              const body = {
                employeeId: input.employee || window._currentEditingEmployeeId || null,
                documentType: input.category || 'Agreement',
                displayName: input.file || 'Employee Document',
                status: 'verified'
              };
              const res = await api.create('HrDocumentRef', body);
              api.clearCache('HrDocumentRef');
              return { status: 'succeeded', demo: false, data: res, message: 'Document attached successfully' };
            }

            return { status: 'succeeded', demo: false };
          } catch (e) {
            console.error('[rapiderPeopleAdapter] Error executing ' + command, e);
            throw e;
          }
        }
      };

      // --- GLOBAL MODAL CONFIRMATION DIALOG & ALERT OVERRIDE ---
      window.showConfirmModal = function(options) {
        options = options || {};
        let modal = document.getElementById('rapiderGlobalConfirmModal');
        if (!modal) {
          modal = document.createElement('div');
          modal.id = 'rapiderGlobalConfirmModal';
          modal.className = 'fixed inset-0 z-[99999] flex items-center justify-center bg-black/60 backdrop-blur-sm transition-opacity duration-200';
          modal.setAttribute('role', 'dialog');
          modal.setAttribute('aria-modal', 'true');
          modal.innerHTML = '' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 p-6 max-w-md w-full mx-4 transform transition-all scale-100">' +
              '<div class="flex items-start gap-4">' +
                '<div id="rapiderConfirmIconContainer" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0">' +
                  '<i id="rapiderConfirmIcon" class="fas fa-trash-alt text-xl"></i>' +
                '</div>' +
                '<div class="flex-1 min-w-0">' +
                  '<h3 id="rapiderConfirmTitle" class="text-lg font-bold text-slate-900 dark:text-white leading-snug">Confirm Action</h3>' +
                  '<p id="rapiderConfirmMessage" class="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed"></p>' +
                '</div>' +
              '</div>' +
              '<div class="mt-6 flex items-center justify-end gap-3 pt-2">' +
                '<button id="rapiderConfirmCancelBtn" type="button" class="px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors border border-slate-200 dark:border-slate-700">' +
                  'Cancel' +
                '</button>' +
                '<button id="rapiderConfirmOkBtn" type="button" style="color: #ffffff !important;" class="px-4 py-2 text-sm font-semibold !text-white text-white rounded-xl shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-offset-2 cursor-pointer">' +
                  'Confirm' +
                '</button>' +
              '</div>' +
            '</div>';
          document.body.appendChild(modal);
        }

        const titleEl = modal.querySelector('#rapiderConfirmTitle');
        const msgEl = modal.querySelector('#rapiderConfirmMessage');
        const okBtn = modal.querySelector('#rapiderConfirmOkBtn');
        const cancelBtn = modal.querySelector('#rapiderConfirmCancelBtn');
        const iconContainer = modal.querySelector('#rapiderConfirmIconContainer');
        const iconEl = modal.querySelector('#rapiderConfirmIcon');

        titleEl.textContent = options.title || 'Confirm Action';
        msgEl.textContent = options.message || 'Are you sure you want to proceed?';
        okBtn.textContent = options.okText || (options.isDanger ? 'Delete' : 'Confirm');
        cancelBtn.textContent = options.cancelText || 'Cancel';

        if (options.isDanger !== false) {
          iconContainer.className = 'w-12 h-12 rounded-xl flex items-center justify-center shrink-0 bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400';
          iconEl.className = 'fas fa-exclamation-triangle text-xl';
          okBtn.className = 'px-4 py-2 text-sm font-semibold !text-white text-white bg-red-600 hover:bg-red-700 focus:ring-red-500 rounded-xl shadow-sm hover:shadow transition-all cursor-pointer';
          okBtn.style.setProperty('color', '#ffffff', 'important');
        } else {
          iconContainer.className = 'w-12 h-12 rounded-xl flex items-center justify-center shrink-0 bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400';
          iconEl.className = 'fas fa-question-circle text-xl';
          okBtn.className = 'px-4 py-2 text-sm font-semibold !text-white text-white bg-blue-600 hover:bg-blue-700 focus:ring-blue-500 rounded-xl shadow-sm hover:shadow transition-all cursor-pointer';
          okBtn.style.setProperty('color', '#ffffff', 'important');
        }

        modal.classList.remove('hidden');

        function cleanup() {
          modal.classList.add('hidden');
          okBtn.onclick = null;
          cancelBtn.onclick = null;
        }

        cancelBtn.onclick = () => {
          cleanup();
          if (typeof options.onCancel === 'function') options.onCancel();
        };

        okBtn.onclick = async () => {
          cleanup();
          if (typeof options.onConfirm === 'function') {
            try {
              await options.onConfirm();
            } catch (err) {
              console.error('[showConfirmModal] onConfirm error:', err);
            }
          }
        };
      };
      window.rapiderApi.showConfirmModal = window.showConfirmModal;

      window.rapiderApi.isPrivateFileUrl = function(url) {
        if (!url || typeof url !== 'string') return false;
        let val = url.trim().replace(new RegExp('^unsafe:', 'i'), '');
        if (window.location && window.location.origin && val.startsWith(window.location.origin + '/rapider-private-file/')) {
          val = val.slice(window.location.origin.length);
        }
        return new RegExp('^(?:rapider-private-file://|rapider-private-file:/?|(?:\\\\.?/)?rapider-private-file/)', 'i').test(val);
      };

      window.rapiderApi.resolvePrivateFileUrl = function(urlOrKey) {
        if (!urlOrKey || typeof urlOrKey !== 'string') return Promise.reject(new Error('Private file reference is required.'));
        window.__rapiderPrivateFileReqs = window.__rapiderPrivateFileReqs || {};
        const reqId = 'rpf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
        return new Promise((resolve, reject) => {
          window.__rapiderPrivateFileReqs[reqId] = { resolve, reject };
          window.parent.postMessage({
            type: 'RAPIDER_PRIVATE_FILE_REQUEST',
            reqId,
            action: 'resolveUrl',
            ref: urlOrKey.trim()
          }, '*');
        });
      };

      window.rapiderApi.downloadPrivateFile = function(urlOrKey, fileName) {
        if (!urlOrKey || typeof urlOrKey !== 'string') return Promise.reject(new Error('Private file reference is required.'));
        window.__rapiderPrivateFileReqs = window.__rapiderPrivateFileReqs || {};
        const reqId = 'rpf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
        return new Promise((resolve, reject) => {
          window.__rapiderPrivateFileReqs[reqId] = { resolve, reject };
          window.parent.postMessage({
            type: 'RAPIDER_PRIVATE_FILE_REQUEST',
            reqId,
            action: 'download',
            ref: urlOrKey.trim(),
            fileName: fileName || undefined
          }, '*');
        });
      };

      // Safe Interceptor: Block Native Browser Alert & Toastify Instead
      window.alert = function(message) {
        console.warn('[Rapider] Blocked native alert():', message);
        if (window.rapiderApi && window.rapiderApi.showNotification) {
          window.rapiderApi.showNotification({
            type: 'warning',
            message: String(message)
          });
        }
      };

      // Native Window Listeners
      window.addEventListener('message', function(event) {
        if (!event.data) return;

        if (event.data.type === 'RAPIDER_PRIVATE_FILE_RESPONSE') {
          const reqs = window.__rapiderPrivateFileReqs || {};
          const pending = reqs[event.data.reqId];
          if (pending) {
            delete reqs[event.data.reqId];
            if (event.data.error) pending.reject(new Error(event.data.error));
            else pending.resolve(event.data.downloadUrl);
          }
          return;
        }

        // Dark Mode Toggle from Harness
        if (event.data.type === 'TOGGLE_DARK_MODE') {
          const isDark = Boolean(event.data.isDark);
          document.documentElement.classList.toggle('dark', isDark);
          if (document.body) {
            document.body.classList.toggle('dark', isDark);
          }
          try {
            document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
          } catch(e) {}
          window.dispatchEvent(new CustomEvent('themechange', { detail: { isDark } }));
        }

        // Application Theme Override from Harness / Workspace Settings
        if (event.data.type === 'SET_APP_THEME') {
          const nextThemeKey = String(event.data.themeKey || 'default').trim() || 'default';
          const nextThemeCss = typeof event.data.themeCss === 'string' ? event.data.themeCss : '';
          document.documentElement.setAttribute('data-rapider-theme', nextThemeKey);
          let styleEl = document.getElementById('rapider-active-app-theme');
          if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'rapider-active-app-theme';
            styleEl.setAttribute('data-rapider-injected', 'true');
            document.head.appendChild(styleEl);
          }
          styleEl.setAttribute('data-theme-key', nextThemeKey);
          styleEl.textContent = nextThemeCss;
          window.dispatchEvent(new CustomEvent('rapider:appthemechange', { detail: { themeKey: nextThemeKey } }));
        }

        // Cross-Iframe Broadcasts from Harness Broker
        if (event.data.type === 'RAPIDER_BROADCAST_RECEIVE') {
          const callbacks = window.rapiderApi.listeners[event.data.eventName] || [];
          callbacks.forEach(cb => cb(event.data.payload));
        }
      });

      // Forward hashchange to harness navigate
      window.addEventListener('hashchange', function() {
        let hash = window.location.hash;
        if (hash.startsWith('#/')) hash = hash.substring(2);
        else if (hash.startsWith('#')) hash = hash.substring(1);
        
        if (hash) {
          const parts = hash.split('?');
          const route = parts[0].replace(/\\.html$/, '');
          const queryParams = {};
          if (parts[1]) {
            const sp = new URLSearchParams(parts[1]);
            for (const [k, v] of sp.entries()) queryParams[k] = v;
          }
          if (window.rapiderApi && typeof window.rapiderApi.navigate === 'function') {
            window.rapiderApi.navigate(route, { queryParams });
          }
        }
      });

      // Global link interceptor: Prevent <base href="/assets/"> hijacking links
      document.addEventListener('click', function(e) {
        const anchor = e.target.closest('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href');
        if (!href) return;
        if (window.rapiderApi && typeof window.rapiderApi.isPrivateFileUrl === 'function' && window.rapiderApi.isPrivateFileUrl(href)) {
          e.preventDefault();
          e.stopPropagation();
          window.rapiderApi.downloadPrivateFile(href, anchor.getAttribute('download') || undefined).catch(err => {
            console.error('[RapiderHarnessIframe] Failed to download private file:', err);
          });
          return;
        }
        if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) return;
        if (anchor.getAttribute('target') === '_blank') return;

        // Relative internal route, .html file, or hash link
        e.preventDefault();
        e.stopPropagation();

        let target = href;
        if (target.startsWith('#/')) target = target.slice(2);
        else if (target.startsWith('#')) target = target.slice(1);
        else if (target.startsWith('./')) target = target.slice(2);
        else if (target.startsWith('/')) target = target.slice(1);

        const parts = target.split('?');
        const route = parts[0].replace(/\\.html$/, '');
        const queryParams = {};
        if (parts[1]) {
          const sp = new URLSearchParams(parts[1]);
          for (const [k, v] of sp.entries()) queryParams[k] = v;
        }

        if (window.rapiderApi && typeof window.rapiderApi.navigate === 'function') {
          window.rapiderApi.navigate(route, { queryParams });
        } else {
          window.parent.postMessage({
            type: 'RAPIDER_UI_ACTION',
            action: { type: 'navigate', payload: { route: route, queryParams: queryParams } }
          }, '*');
        }
      }, true);

      // Auto-resolve <img src="rapider-private-file..."> elements inside iframe
      (function() {
        const resolveIframePrivateMedia = () => {
          if (!window.rapiderApi || typeof window.rapiderApi.isPrivateFileUrl !== 'function') return;
          document.querySelectorAll('img[src], video[src], audio[src], source[src]').forEach(el => {
            const rawSrc = el.getAttribute('src');
            if (!rawSrc || !window.rapiderApi.isPrivateFileUrl(rawSrc) || el.dataset.rapiderResolving === 'true') return;
            el.dataset.rapiderResolving = 'true';
            window.rapiderApi.resolvePrivateFileUrl(rawSrc)
              .then(url => { if (url && el.src !== url) el.src = url; })
              .catch(() => {})
              .finally(() => { delete el.dataset.rapiderResolving; });
          });
        };
        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', resolveIframePrivateMedia);
        } else {
          resolveIframePrivateMedia();
        }
        if (typeof MutationObserver !== 'undefined') {
          new MutationObserver(() => resolveIframePrivateMedia()).observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src']
          });
        }
      })();
    </script>
  `;

  const appThemeStyleTag = `<style data-rapider-injected="true" id="rapider-active-app-theme" data-theme-key="${safeThemeKey}">\n${appThemeCss || ''}\n</style>`;

  // Inject into document
  if (!completeHtml.includes('<head>')) {
    completeHtml = `
      <!DOCTYPE html>
      <html data-rapider-theme="${safeThemeKey}" ${activeClassMode} lang="en">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          ${injectedHeadAssets}
          ${rapiderSdkScript}
          ${appThemeStyleTag}
        </head>
        <body class="bg-body-background text-primary-text min-h-screen">
          ${completeHtml}
        </body>
      </html>
    `;
  } else {
    completeHtml = completeHtml.replace('</head>', `${injectedHeadAssets}\n${rapiderSdkScript}\n${appThemeStyleTag}\n</head>`);
    if (activeClassMode) {
      if (completeHtml.includes('<html')) {
        if (!completeHtml.includes('class="dark"')) {
          completeHtml = completeHtml.replace('<html', `<html ${activeClassMode}`);
        }
      } else {
        completeHtml = `<html ${activeClassMode}>\n${completeHtml}\n</html>`;
      }
    } else {
      completeHtml = completeHtml.replace(/<html[^>]*class=["'][^"']*dark[^"']*["'][^>]*>/i, match => match.replace('dark', '').trim());
    }

    if (completeHtml.includes('<html')) {
      completeHtml = completeHtml.replace(/<html([^>]*)>/i, (match, attrs) => {
        const cleanedAttrs = attrs.replace(/\s*data-rapider-theme=["'][^"']*["']/gi, '');
        return `<html data-rapider-theme="${safeThemeKey}"${cleanedAttrs}>`;
      });
    }

    // Align with production viewer: replace local assets/ paths to absolute /assets/ so base tag doesn't double them
    completeHtml = completeHtml.replace(/(href|src)=["'](?:\.\/|\/)?assets\/(.*?)["']/gi, `$1="/assets/$2"`);

    // Move <base href="/assets/"> to the VERY beginning of <head>
    completeHtml = completeHtml.replace(/<base data-rapider-injected="true" href="\/assets\/">/g, '');
    completeHtml = completeHtml.replace(/<head[^>]*>/i, match => match + '\n    <base data-rapider-injected="true" href="/assets/">');
  }

  return completeHtml;
}

/**
 * Universal Reverse Proxy for Backend Calls
 * Resolves target backend from header `x-target-backend-url` or falls back to DEFAULT_BACKEND.
 * Completely eliminates browser CORS hurdles during local testing.
 */
app.all('/api/proxy/*', (req, res) => {
  const targetBaseUrl = req.headers['x-target-backend-url'] || DEFAULT_BACKEND;
  const targetPath = req.params[0]; // subpath after /api/proxy/

  // Reconstruct full query string
  const queryString = req.url.includes('?') ? req.url.substring(req.url.indexOf('?')) : '';
  const fullTargetUrl = `${targetBaseUrl.replace(/\/$/, '')}/${targetPath}${queryString}`;

  try {
    const parsedUrl = new URL(fullTargetUrl);
    const isHttps = parsedUrl.protocol === 'https:';
    const client = isHttps ? https : http;

    // Filter and prepare headers to forward
    const forwardedHeaders = { ...req.headers };
    delete forwardedHeaders['host'];
    delete forwardedHeaders['x-target-backend-url'];
    delete forwardedHeaders['content-length'];

    const requestOptions = {
      method: req.method,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      headers: forwardedHeaders,
      timeout: 30000
    };

    const proxyReq = client.request(requestOptions, (proxyRes) => {
      res.status(proxyRes.statusCode);
      // Forward response headers
      Object.keys(proxyRes.headers).forEach(header => {
        res.setHeader(header, proxyRes.headers[header]);
      });
      proxyRes.pipe(res);
    });

    proxyReq.on('error', (err) => {
      console.error(`[Proxy Error] ${req.method} ${fullTargetUrl}:`, err.message);
      res.status(502).json({
        error: 'Proxy Error',
        message: err.message,
        targetUrl: fullTargetUrl
      });
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      res.status(504).json({ error: 'Gateway Timeout', targetUrl: fullTargetUrl });
    });

    // Write body if present
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && req.body) {
      if (typeof req.body === 'object' && !Array.isArray(req.body)) {
        Object.keys(req.body).forEach(k => {
          if (req.body[k] === null) delete req.body[k];
        });
      }
      const bodyData = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      proxyReq.setHeader('Content-Type', 'application/json');
      proxyReq.setHeader('Content-Length', Buffer.byteLength(bodyData));
      proxyReq.write(bodyData);
    }

    proxyReq.end();
  } catch (err) {
    console.error(`[Proxy Exception] ${fullTargetUrl}:`, err.message);
    res.status(500).json({ error: 'Proxy Setup Exception', message: err.message });
  }
});

app.get('/api/config', (req, res) => {
  const config = { ...localConfig };
  if (fs.existsSync(localEnvPath)) {
    try {
      const content = fs.readFileSync(localEnvPath, 'utf8');
      content.split('\n').forEach(line => {
        const match = line.match(/^([^=]+)=(.*)$/);
        if (match) {
          const key = match[1].trim();
          const val = match[2].trim().replace(/^['"](.*)['"]$/, '$1');
          config[key] = val;
        }
      });
    } catch (e) { }
  }

  const email = config.HARNESS_TEST_EMAIL || config.RAPIDER_TEST_EMAIL || process.env.HARNESS_TEST_EMAIL || process.env.RAPIDER_TEST_EMAIL || '';
  const password = config.HARNESS_TEST_PASSWORD || config.RAPIDER_TEST_PASSWORD || process.env.HARNESS_TEST_PASSWORD || process.env.RAPIDER_TEST_PASSWORD || '';
  const projectId = config.HARNESS_TEST_PROJECT_ID || config.RAPIDER_TEST_PROJECT_ID || process.env.HARNESS_TEST_PROJECT_ID || process.env.RAPIDER_TEST_PROJECT_ID || '';
  const backendUrl = config.BACKEND_URL || config.RAPIDER_TEST_API_URL || process.env.BACKEND_URL || process.env.RAPIDER_TEST_API_URL || 'https://dev.api.rappider.com';

  res.json({
    ...config,
    HARNESS_TEST_EMAIL: email,
    HARNESS_TEST_PASSWORD: password,
    HARNESS_TEST_PROJECT_ID: projectId,
    RAPIDER_TEST_EMAIL: email,
    RAPIDER_TEST_PASSWORD: password,
    RAPIDER_TEST_PROJECT_ID: projectId,
    BACKEND_URL: backendUrl
  });
});

// ==========================================================================
// SCREEN GUIDE HARNESS ROUTES & STATIC MOUNTS
// (Primary route: /screen-guide, API: /api/screen-guide & /api/screen-guides)
// ==========================================================================
const { createScreenGuidesRouter, DEFAULT_GUIDES_DIR, DEFAULT_MANUAL_DIR } = require('./screen-guides-router');
const guidesDirArg = getArg('guides-dir', null);
const manualDirArg = getArg('manual-dir', null);
const manifestArg = getArg('manifest', process.env.SCREEN_GUIDE_MANIFEST || null);
const resolvedManifestArgPath = manifestArg ? path.resolve(__dirname, manifestArg) : null;
const priorityGuideAppDir = resolvedManifestArgPath
  ? path.dirname(resolvedManifestArgPath)
  : ((defaultAppArg || process.env.SCREEN_GUIDE_APP_DIR) ? resolveAppDir(defaultAppArg || process.env.SCREEN_GUIDE_APP_DIR) : null);
const screenGuidesRouter = createScreenGuidesRouter(guidesDirArg, manualDirArg, {
  defaultAppDir: priorityGuideAppDir,
  manifestPath: resolvedManifestArgPath
});
app.use(['/api/screen-guide', '/api/screen-guides'], screenGuidesRouter);

// Screen Guide harness routes (/screen-guide is canonical; /slideshow and /screen-guides supported)
app.get(['/screen-guide', '/slideshow', '/screen-guides', '/guides'], (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname, 'public/slideshow.html'));
});

// Scoped static paths for screen guide assets
const priorityAppGuidesDir = priorityGuideAppDir
  ? path.join(priorityGuideAppDir, 'documentation', 'screen_guides')
  : null;
const resolvedGuidesDir =
  guidesDirArg ||
  process.env.SCREEN_GUIDES_DIR ||
  (priorityAppGuidesDir && fs.existsSync(priorityAppGuidesDir) ? priorityAppGuidesDir : DEFAULT_GUIDES_DIR);
if (fs.existsSync(path.join(resolvedGuidesDir, 'images'))) {
  app.use(['/screen-guide/images', '/screen-guides/images'], express.static(path.join(resolvedGuidesDir, 'images'), { maxAge: '1h' }));
}
if (fs.existsSync(path.join(resolvedGuidesDir, 'raw_captures'))) {
  app.use(['/screen-guide/raw_captures', '/screen-guides/raw_captures'], express.static(path.join(resolvedGuidesDir, 'raw_captures'), { maxAge: '1h' }));
}

// Fallback to index.html for client-side routing
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

// Start Server
app.listen(PORT, () => {
  console.log('================================================================');
  console.log(`🚀 Rappider Application Test Harness is running!`);
  console.log(`📡 URL: http://localhost:${PORT}`);
  console.log(`🖼️ Screen Guide Harness: http://localhost:${PORT}/screen-guide`);
  console.log(`🎯 Default App: ${DEFAULT_APP_DIR}`);
  console.log(`🔗 Target Backend: ${DEFAULT_BACKEND}`);
  console.log('================================================================');
});
