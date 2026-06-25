/*
 * Injects JARVIS's permission set into the AndroidManifest.xml that
 * `npx cap add android` generates. Idempotent — safe to run on every build.
 * Usage: node inject-permissions.js <path-to-AndroidManifest.xml>
 */
const fs = require('fs');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('Manifest not found:', file);
  process.exit(1);
}

const PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.ACCESS_WIFI_STATE',
  'android.permission.WAKE_LOCK',
  'android.permission.VIBRATE',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.CALL_PHONE',
  'android.permission.SEND_SMS',
  'android.permission.READ_SMS',
  'android.permission.READ_CONTACTS',
  'android.permission.READ_CALENDAR',
  'android.permission.WRITE_CALENDAR',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.REQUEST_INSTALL_PACKAGES',
  'android.permission.SET_ALARM',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.USE_EXACT_ALARM',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.QUERY_ALL_PACKAGES'
];

let xml = fs.readFileSync(file, 'utf8');

// Build the lines we still need.
const toAdd = PERMISSIONS
  .filter(p => !xml.includes(`android:name="${p}"`))
  .map(p => `    <uses-permission android:name="${p}" />`);

if (toAdd.length) {
  // Insert right after the opening <manifest ...> tag.
  xml = xml.replace(/(<manifest[^>]*>)/, `$1\n${toAdd.join('\n')}`);
  console.log(`Injected ${toAdd.length} permission(s).`);
} else {
  console.log('All permissions already present.');
}

// Allow http(s) WebView traffic + make the app debuggable for sideload installs.
if (!xml.includes('android:usesCleartextTraffic')) {
  // Capacitor's <application> tag is multiline, so match the tag name + word
  // boundary rather than assuming a trailing space.
  xml = xml.replace(/<application\b/, '<application android:usesCleartextTraffic="true"');
  console.log('Enabled cleartext traffic.');
} else {
  console.log('Cleartext traffic already configured.');
}

fs.writeFileSync(file, xml);
console.log('Manifest updated:', file);
