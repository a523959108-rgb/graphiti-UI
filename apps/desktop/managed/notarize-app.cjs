const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = async ({appOutDir, packager}) => {
  if (process.env.GRAPHITI_OFFICIAL_BUILD !== '1') return;
  const app = path.join(appOutDir, packager.appInfo.productFilename + '.app');
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','-R',
    'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', app]);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'graphiti-notary-'));
  try {
    const zip = path.join(dir, 'application.zip');
    execFileSync('/usr/bin/ditto', ['-c','-k','--keepParent',app,zip]);
    const result = JSON.parse(execFileSync('/usr/bin/xcrun', ['notarytool','submit',zip,
      '--keychain-profile',process.env.GRAPHITI_NOTARY_PROFILE,'--wait','--output-format','json'],{encoding:'utf8'}));
    if (result.status !== 'Accepted') throw Error('Apple 公证结果 ' + result.status + ' · ' + result.id);
    execFileSync('/usr/bin/xcrun',['stapler','staple',app],{stdio:'inherit'});
    execFileSync('/usr/bin/xcrun',['stapler','validate',app],{stdio:'inherit'});
  } finally { rmSync(dir, {recursive:true,force:true}); }
};
