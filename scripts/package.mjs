import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

if (process.platform !== 'darwin') throw new Error('Space.app 포장은 macOS에서 실행해 주세요.');
const folders = await packager({
  dir: '.', name: 'Space', platform: 'darwin', arch: process.arch,
  out: 'out', overwrite: true, asar: true, appBundleId: 'dev.space.office',
  // shortcut: <사용자 미확인> 포장본에는 실행에 필요한 dist, 화면, 의존성과 package.json만 넣는다.
  ignore: [/^\/(?!dist(?:\/|$)|src(?:\/|$)|node_modules(?:\/|$)|package\.json$)/, /^\/src\/(?!renderer(?:\/|$))/],
});
for (const folder of folders) {
  const bundle = join(folder, 'Space.app');
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  console.log(bundle);
}
