// Folds the production build into one HTML file, for hosts that serve a single page.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
const dir = 'dist/assets/', files = readdirSync(dir);
const js = readFileSync(dir + files.find((f) => f.endsWith('.js')), 'utf8').replaceAll('</script', '<\\/script');
const css = readFileSync(dir + files.find((f) => f.endsWith('.css')), 'utf8')
  .replace(/,\s*url\([^)]*\.woff\)\s*format\(["']?woff["']?\)/g, '')
  .replace(/url\(["']?(?:\.\/|assets\/)*([^)"']+\.woff2)["']?\)/g, (_, f) => `url(data:font/woff2;base64,${readFileSync(dir + f).toString('base64')})`);
const html = readFileSync('dist/index.html', 'utf8')
  .replace(/<script type="module"[^>]*><\/script>/, '').replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
  .replace('</body>', () => `<script type="module">${js}</script>\n</body>`);
mkdirSync('dist-single', { recursive: true });
writeFileSync('dist-single/index.html', html);
console.log('dist-single/index.html', (html.length / 1e6).toFixed(1), 'MB');
