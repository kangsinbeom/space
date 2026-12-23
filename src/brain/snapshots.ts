import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isSecret } from '../runner/guard.js';

type Entry = { kind: 'file' | 'directory' | 'link'; mode: number; hash?: string; target?: string };
type Tree = Record<string, Entry>;
type Snapshot = { id: string; root: string; createdAt: string; secrets: string[]; before: Tree; after?: Tree; excluded: string[] };
export type SavedSnapshot = { id: string; createdAt: string; undo?: boolean };
export type Change = { path: string; action: 'restore' | 'remove'; conflict: boolean; blocked?: string };
export type Preview = { token: string; snapshotId: string; files: Change[]; excluded: string[]; notice?: string };
const same = (a: Entry | undefined, b: Entry | undefined) => JSON.stringify(a) === JSON.stringify(b);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const inside = (root: string, path: string) => { const r = relative(root, path); return !isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`); };
const matches = (value: string, pattern: string) => new RegExp('^' + pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i').test(value);
function excludedPath(path: string, secrets: string[]) {
  return path.split(sep).some(p => ['.git', 'node_modules', '.venv'].includes(p.toLowerCase()) || isSecret(p)) || secrets.some(p => matches(path, p) || path.split(sep).some(part => matches(part, p)) || inside(resolve('/', p), resolve('/', path)));
}
async function expandedSecrets(root: string, secrets: string[]) {
  const expanded = [...secrets];
  for (const name of secrets) {
    try { const target = await realpath(resolve(root, name)); if (inside(root, target)) expanded.push(relative(root, target)); }
    catch (e) { if (!missing(e)) throw e; }
  }
  return expanded;
}
async function hash(path: string) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}
async function scan(root: string, secrets: string[], destination?: string, outputs: string[] = []) {
  const entries: Tree = Object.create(null), excluded: string[] = [];
  if (!(await lstat(root)).isDirectory()) throw new Error('프로젝트 폴더가 바뀌었습니다. 원래 폴더를 확인해 주세요.');
  async function visit(folder: string, prefix = '') {
    for (const item of (await readdir(folder)).sort()) {
      const path = prefix ? join(prefix, item) : item;
      if (excludedPath(path, secrets) || outputs.some(output => path === output || path.startsWith(output + sep))) { excluded.push(path); continue; }
      const source = join(root, path), target = destination && join(destination, path);
      const stat = await lstat(source);
      const mode = stat.mode & 0o777;
      if (stat.isSymbolicLink()) {
        const link = await readlink(source);
        entries[path] = { kind: 'link', mode: 0, target: link };
        if (target) await symlink(link, target);
      } else if (stat.isDirectory()) {
        entries[path] = { kind: 'directory', mode };
        if (target) await mkdir(target, { mode: 0o700 });
        await visit(source, path);
      } else if (stat.isFile()) {
        if (target) await copyFile(source, target, constants.COPYFILE_FICLONE);
        entries[path] = { kind: 'file', mode, hash: await hash(target ?? source) };
      } else throw new Error(`저장할 수 없는 파일입니다: ${path}`);
    }
  }
  await visit(root);
  return { entries, excluded };
}

// 시험 결과 폴더만 원본 비교에서 뺀다. 링크는 따라가지 않고 링크 자체의 변경을 검사한다.
// shortcut: <사용자 미확인> 프로젝트 안 임시 결과물은 아래 폴더 이름으로 한정한다.
export const testOutputPaths = ['dist', 'coverage', '.pytest_cache', 'node_modules/.cache', 'tmp', '.tmp'];
export async function sourceState(root: string, secrets: string[]) {
  const { entries } = await scan(root, await expandedSecrets(root, secrets), undefined, testOutputPaths);
  return entries;
}
export function changedSources(before: Tree, after: Tree) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(path => !same(before[path], after[path])).sort();
}

export function createSnapshots(dataDir: string, now: () => string) {
  const home = join(dataDir, 'snapshots');
  const plans = new Map<string, { snapshot: Snapshot; signature: string }>();
  // starting: 앱을 켤 때는 저장 중인 것이 없으므로 기록 없이 남은 폴더는 저장하다 만 것이다.
  async function cleanup(starting = false) {
    let names: string[];
    try { names = await readdir(home); } catch (e) { if (missing(e)) return; throw e; }
    for (const name of names) {
      try {
        const record = JSON.parse(await readFile(join(home, name, 'snapshot.json'), 'utf8')) as Snapshot;
        if (Date.parse(now()) - Date.parse(record.createdAt) >= 30 * 86400000) await rm(join(home, name), { recursive: true, force: true });
      } catch (e) {
        if (!missing(e)) throw e;
        if (starting) await rm(join(home, name), { recursive: true, force: true });
      }
    }
  }
  // 시작할 때 정리하되, 읽기 대화에는 저장 폴더를 만들지 않는다.
  let cleanupError: unknown;
  const ready = cleanup(true).catch(e => { cleanupError = e; });
  async function prepare() { await ready; if (cleanupError) throw cleanupError; await cleanup(); }
  async function write(record: Snapshot) {
    const path = join(home, record.id, 'snapshot.json');
    await writeFile(`${path}.tmp`, JSON.stringify(record), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
  async function load(id: string, root: string) {
    await prepare();
    const record = JSON.parse(await readFile(join(home, id, 'snapshot.json'), 'utf8')) as Snapshot;
    Object.setPrototypeOf(record.before, null);
    if (record.after) Object.setPrototypeOf(record.after, null);
    if (record.root !== root) throw new Error('이 프로젝트의 저장 상태가 아닙니다.');
    return record;
  }
  async function save(root: string, secrets: string[]): Promise<{ saved: SavedSnapshot; excluded: string[] }> {
    await prepare();
    const id = randomUUID(), folder = join(home, id);
    try {
      await mkdir(join(folder, 'files'), { recursive: true, mode: 0o700 });
      const expanded = await expandedSecrets(root, secrets);
      const { entries, excluded } = await scan(root, expanded, join(folder, 'files'));
      const record: Snapshot = { id, root, createdAt: now(), secrets: expanded, before: entries, excluded };
      await write(record);
      return { saved: { id, createdAt: record.createdAt }, excluded };
    } catch (e) { await rm(folder, { recursive: true, force: true }); throw e; }
  }
  async function finish(id: string, root: string) {
    const record = await load(id, root);
    record.after = (await scan(root, record.secrets)).entries;
    await write(record);
  }
  async function preview(id: string, root: string, secrets: string[]): Promise<Preview> {
    const record = await load(id, root);
    const omitted = await expandedSecrets(root, [...record.secrets, ...secrets]);
    const current = await scan(root, omitted);
    const files: Change[] = [];
    for (const path of [...new Set([...Object.keys(record.before), ...Object.keys(current.entries)])].sort()) {
      if (excludedPath(path, omitted) || same(record.before[path], current.entries[path])) continue;
      const before = record.before[path], present = current.entries[path];
      const change: Change = { path, action: before ? 'restore' : 'remove', conflict: !record.after || !same(current.entries[path], record.after[path]) };
      for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) {
        if (current.entries[parent] && current.entries[parent].kind === 'link') change.blocked = '중간 폴더가 링크로 바뀌어 쓰지 않습니다.';
      }
      if (before?.kind === 'directory' && present?.kind === 'link') change.blocked = '중간 폴더가 링크로 바뀌어 쓰지 않습니다.';
      if (present?.kind === 'directory' && before?.kind !== 'directory' && current.excluded.some(p => p.startsWith(path + sep))) change.blocked = '제외한 파일이 들어 있어 이 폴더는 바꾸지 않습니다.';
      files.push(change);
    }
    const token = randomUUID();
    // 확인은 가장 최근에 보여 준 목록 한 번에만 적용한다.
    for (const [key, plan] of plans) if (plan.snapshot.root === root) plans.delete(key);
    plans.set(token, { snapshot: record, signature: JSON.stringify(current) });
    return { token, snapshotId: id, files, excluded: [...new Set([...record.excluded, ...current.excluded])].sort() };
  }
  async function restore(token: string, root: string, secrets: string[], overwrite: boolean): Promise<{ preview?: Preview; undo?: SavedSnapshot; skipped?: string[] }> {
    const plan = plans.get(token);
    if (!plan || plan.snapshot.root !== root) throw new Error('파일 목록을 다시 확인해 주세요.');
    const next = await preview(plan.snapshot.id, root, secrets);
    const latest = plans.get(next.token)!;
    if (latest.signature !== plan.signature) return { preview: { ...next, notice: '미리 보기 뒤 파일이 바뀌었습니다. 목록을 다시 확인해 주세요.' } };
    if (next.files.some(f => f.conflict && !f.blocked) && !overwrite) return { preview: { ...next, notice: '작업 뒤 고친 파일을 덮어쓰려면 확인란을 선택해 주세요.' } };
    const undo = await save(root, [...plan.snapshot.secrets, ...secrets]);
    // 되돌리기 직전 저장 중에도 바뀌었으면 쓰지 않고 다시 보여 준다.
    const checked = await preview(plan.snapshot.id, root, secrets);
    if (plans.get(checked.token)!.signature !== latest.signature) return { preview: { ...checked, notice: '파일이 다시 바뀌었습니다. 목록을 다시 확인해 주세요.' } };
    plans.delete(checked.token);
    const changes = checked.files.filter(f => !f.blocked), skipped = checked.files.filter(f => f.blocked).map(f => f.path);
    try {
      // 폴더는 비었을 때만 지운다. 제외한 파일을 재귀 삭제하지 않는다.
      for (const change of [...changes].sort((a, b) => b.path.split(sep).length - a.path.split(sep).length)) {
        const path = join(root, change.path);
        if (!await safeParents(root, change.path, true)) continue;
        let stat;
        try { stat = await lstat(path); } catch (e) { if (missing(e)) continue; throw e; }
        const before = plan.snapshot.before[change.path];
        if (stat.isDirectory() && before?.kind === 'directory') continue;
        if (stat.isDirectory()) await rmdir(path); else await rm(path);
      }
      for (const change of [...changes].sort((a, b) => a.path.split(sep).length - b.path.split(sep).length)) {
        const entry = plan.snapshot.before[change.path];
        if (!entry) continue;
        await safeParents(root, change.path);
        const target = join(root, change.path);
        if (entry.kind === 'directory') await mkdir(target, { recursive: true, mode: 0o700 });
        else if (entry.kind === 'link') await symlink(entry.target!, target);
        else { await copyFile(join(home, plan.snapshot.id, 'files', change.path), target, constants.COPYFILE_FICLONE); await chmod(target, entry.mode); }
      }
      for (const change of [...changes].reverse()) {
        const entry = plan.snapshot.before[change.path];
        if (entry?.kind === 'directory') { await safeParents(root, change.path); await chmod(join(root, change.path), entry.mode); }
      }
    } catch (e) {
      try { await finish(undo.saved.id, root); } catch { skipped.push('되돌리기 직전 상태의 비교 기록을 남기지 못해 다시 되돌릴 때 확인이 필요합니다.'); }
      return { undo: { ...undo.saved, undo: true }, skipped: [...skipped, `되돌리기가 멈췄습니다: ${e instanceof Error ? e.message : String(e)}`] };
    }
    try { await finish(undo.saved.id, root); } catch { skipped.push('되돌리기 직전 상태의 비교 기록을 남기지 못해 다시 되돌릴 때 확인이 필요합니다.'); }
    return { undo: { ...undo.saved, undo: true }, skipped };
  }
  return { save, finish, preview, restore, async remove(ids: string[]) {
    await ready;
    for (const id of ids) await rm(join(home, id), { recursive: true, force: true });
    for (const [token, plan] of plans) if (ids.includes(plan.snapshot.id)) plans.delete(token);
  } };
}

async function safeParents(root: string, path: string, removing = false) {
  if (!(await lstat(root)).isDirectory()) throw new Error('프로젝트 폴더가 바뀌었습니다.');
  const parts = path.split(sep); parts.pop();
  let folder = root;
  for (const part of parts) {
    folder = join(folder, part);
    try {
      const stat = await lstat(folder);
      if (removing && stat.isFile()) return false;
      if (!stat.isDirectory()) throw new Error(`중간 폴더가 바뀌었습니다: ${path}`);
    } catch (e) { if (!missing(e)) throw e; if (removing) return false; }
  }
  return true;
}
