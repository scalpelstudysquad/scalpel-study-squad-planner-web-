import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const web = path.join(root, 'www');
fs.rmSync(web, { recursive: true, force: true });
fs.mkdirSync(path.join(web, 'vendor'), { recursive: true });

const copy = (from, to) => fs.copyFileSync(path.join(root, from), path.join(web, to));
copy('index.html', 'index.html');
copy('pdf-redesign.js', 'pdf-redesign.js');
copy('privacy-policy.html', 'privacy-policy.html');
copy('icon-192.png', 'icon-192.png');
copy('icon-512.png', 'icon-512.png');
copy('IMG_20260212_225010_213.jpg', 'logo.jpg');
copy('android-app/bridge.js', 'bridge.js');

const download = async (url, dest) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: ${url} (${response.status})`);
  fs.writeFileSync(path.join(web, dest), Buffer.from(await response.arrayBuffer()));
};
await Promise.all([
  download('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'vendor/jspdf.umd.min.js'),
  download('https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js', 'vendor/html2canvas.min.js')
]);

let html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
const replaceOnce = (source, pattern, replacement, label) => {
  const matches = source.match(pattern);
  if (!matches || matches.length !== 1) throw new Error(`Expected exactly one ${label}; found ${matches?.length || 0}`);
  return source.replace(pattern, replacement);
};

html = replaceOnce(html,
  /<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jspdf\/2\.5\.1\/jspdf\.umd\.min\.js"><\/script>/,
  '<script src="./vendor/jspdf.umd.min.js"></script>', 'jsPDF CDN script');
html = replaceOnce(html,
  /<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/html2canvas\/1\.4\.1\/html2canvas\.min\.js"><\/script>/,
  '<script src="./vendor/html2canvas.min.js"></script>', 'html2canvas CDN script');

html = html.replaceAll(
  'https://raw.githubusercontent.com/scalpelstudysquad/scalpel-study-squad-planner-web-/9fbc7289362294966c7ff37470a6830476f405fe/IMG_20260212_225010_213.jpg',
  './logo.jpg'
);

html = replaceOnce(html,
  /function isAllowedDriveSite\(\)\s*\{[\s\S]*?\n\}/,
  `function isAllowedDriveSite(){
  return window.Capacitor?.isNativePlatform?.()===true ||
    location.origin+location.pathname==='https://scalpelstudysquad.github.io/scalpel-study-squad-planner-web-/' ||
    location.origin+location.pathname==='https://sss-20th-staging.pages.dev/';
}`, 'Drive site allowlist function');

html = replaceOnce(html,
  /function connectGoogleDrive\(\)\s*\{[\s\S]*?\n\}/,
  `function connectGoogleDrive(){
  try{
    const native=window.Capacitor?.isNativePlatform?.()===true;
    const returnTo=native?'20thnotebook://oauth-callback':location.origin+location.pathname;
    if(!isAllowedDriveSite())throw new Error('Open the official website or the Android app to connect Google Drive.');
    setDriveStatus('Opening secure Google authorization…','syncing');
    const authUrl=DRIVE_AUTH_WORKER+'/oauth/start?device='+encodeURIComponent(getDriveDeviceId())+'&return_to='+encodeURIComponent(returnTo);
    if(native&&window.AndroidNotebook?.openAuth){window.AndroidNotebook.openAuth(authUrl);return;}
    location.href=authUrl;
  }catch(error){setDriveStatus(error.message,'error');}
}`, 'Drive connect function');

html = html.replace(
  '<script src="./pdf-redesign.js?v=pdf-feedback-2"></script>',
  '<script src="./pdf-redesign.js?v=pdf-feedback-2"></script>\n<script type="module" src="./bridge.js"></script>'
);
if (!html.includes('src="./bridge.js"')) throw new Error('Could not attach Android bridge to packaged app.');
fs.writeFileSync(path.join(web, 'index.html'), html);
console.log('Prepared offline Android web bundle from the current website source.');
