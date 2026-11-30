'use strict';
/**
 * U304 项目级资产库（characters / scenes / props）原子持久化 CRUD 单测。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const projectStore = require('../electron/services/project-store.cjs');

const makeTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zaowu-proj-assets-'));

test('U304 项目级资产库支持默认空值、原子写入、更新、删除与跨重启读取', () => {
  const projectsDir = makeTmp();
  try {
    const proj = projectStore.createProject(projectsDir, {
      name: '短剧第一季',
      description: '跨集复用角色与主场景资产',
    });

    // 初始资产为空结构
    const initial = projectStore.getProjectAssets(projectsDir, proj.id);
    assert.deepEqual(initial, { characters: [], scenes: [], props: [] });

    // 新增角色、场景、道具资产
    const saved1 = projectStore.saveProjectAssets(projectsDir, proj.id, {
      characters: [
        {
          id: 'char_linwan',
          name: '林晚',
          description: '28 岁，深灰色风衣，右手银镯，神情克制',
          refImagePath: path.join(projectsDir, 'linwan-ref.png'),
        },
      ],
      scenes: [
        {
          id: 'scene_alley',
          name: '雨夜旧巷口',
          description: '青石板反光，暖黄路灯与冷蓝雨幕对比',
          refImagePath: path.join(projectsDir, 'alley-ref.png'),
        },
      ],
      props: [
        {
          id: 'prop_bracelet',
          name: '旧银镯',
          description: '内侧刻有年份的磨砂银镯',
          refImagePath: '',
        },
      ],
    });

    assert.equal(saved1.characters.length, 1);
    assert.equal(saved1.characters[0].name, '林晚');
    assert.ok(saved1.characters[0].updatedAt);
    assert.equal(saved1.scenes.length, 1);
    assert.equal(saved1.props.length, 1);

    // 不留 .tmp 临时文件
    const projFolder = path.join(projectsDir, proj.id);
    assert.equal(fs.readdirSync(projFolder).some((f) => f.endsWith('.tmp')), false);

    // 重新从磁盘读取完全一致
    const reloaded = projectStore.getProjectAssets(projectsDir, proj.id);
    assert.equal(reloaded.characters[0].id, 'char_linwan');
    assert.equal(reloaded.scenes[0].name, '雨夜旧巷口');
    assert.equal(reloaded.props[0].name, '旧银镯');

    // 更新角色描述并删掉道具，同时验证按 id 去重与空白项过滤
    const saved2 = projectStore.saveProjectAssets(projectsDir, proj.id, {
      characters: [
        {
          id: 'char_linwan',
          name: '林晚（第二集换装）',
          description: '深色羊绒大衣，依然佩戴旧银镯',
          refImagePath: path.join(projectsDir, 'linwan-v2.png'),
        },
        {
          id: 'char_linwan',
          name: '重复 ID 应被忽略',
          description: 'dup',
        },
        { name: '', description: '', refImagePath: '' },
      ],
      scenes: reloaded.scenes,
      props: [],
    });
    assert.equal(saved2.characters.length, 1);
    assert.equal(saved2.characters[0].name, '林晚（第二集换装）');
    assert.equal(saved2.props.length, 0);

    // 不存在的项目：读取返回空结构，写入明确报错
    assert.deepEqual(projectStore.getProjectAssets(projectsDir, 'proj_not_exists'), {
      characters: [],
      scenes: [],
      props: [],
    });
    assert.throws(() => {
      projectStore.saveProjectAssets(projectsDir, 'proj_not_exists', { characters: [] });
    }, /项目不存在/);
  } finally {
    fs.rmSync(projectsDir, { recursive: true, force: true });
  }
});
