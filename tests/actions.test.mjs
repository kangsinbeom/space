import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('두뇌가 받는 행동은 모두 앱의 허용 목록에도 있다', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const actions = [...read('../src/brain/index.ts').match(/export type Action =[\s\S]*?;\n/)[0].matchAll(/type: '(\w+)'/g)].map(m => m[1]);
  // openConversation은 알림을 눌렀을 때 앱 안에서만 부른다.
  const missing = actions.filter(type => type !== 'openConversation' && !read('../src/main/index.ts').includes(`a.type === '${type}'`));
  assert.ok(actions.length > 10); assert.deepEqual(missing, []);
});
