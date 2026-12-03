// Give engineering builds a consistent local signature after Electron is renamed.
// electron-builder applies the Developer ID signature later when one is configured.
const path = require('node:path');
const {execFileSync} = require('node:child_process');

module.exports = async ({appOutDir, packager}) => {
  if (process.env.GRAPHITI_OFFICIAL_BUILD === '1') return;
  const application = path.join(appOutDir, packager.appInfo.productFilename + '.app');
  execFileSync('/usr/bin/codesign', ['--force','--deep','--sign','-','--timestamp=none',application], {stdio:'inherit'});
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict',application], {stdio:'inherit'});
};
