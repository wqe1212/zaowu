'use strict';
/**
 * 造物 ZaoWu 全局统一命令清单（P-01 / E-03）：
 * UI 按钮 / 快捷键 / Ctrl+K 命令面板 / 造物 Agent 均通过同一套 commandId 与参数校验调度，
 * 避免“前端一套状态逻辑、Agent 另一套旁路”。
 */

const COMMAND_REGISTRY = [
  // ───────── 视图与外观 ─────────
  {
    id: 'view.switch',
    category: 'view',
    title: '切换主工作区视图',
    description: '在对话视图 / 专家画布 / 无限画布 / 表单 / 3D 运镜工作台间切换',
    riskLevel: 'safe',
    side: 'renderer',
    argsSchema: { viewMode: 'agent|canvas|infinite|form|stage3d' },
  },
  {
    id: 'view.openSettings',
    category: 'view',
    title: '打开设置弹窗',
    description: '打开造物全局设置或直达指定分页',
    riskLevel: 'safe',
    side: 'renderer',
    argsSchema: { tab: 'optional string' },
  },
  {
    id: 'theme.toggle',
    category: 'settings',
    title: '切换浅色 / 深色主题',
    description: '在浅色纸墨（Light）与暗夜胶片（Dark）间切换，并同步原生窗口 Overlay',
    riskLevel: 'safe',
    side: 'both',
    argsSchema: { theme: 'optional light|dark' },
  },

  // ───────── 项目管理 (P-05 / E-04) ─────────
  {
    id: 'project.list',
    category: 'project',
    title: '列出全部项目',
    description: '返回全部项目清单（含默认「未分组项目」）与汇总计数',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: {},
  },
  {
    id: 'project.get',
    category: 'project',
    title: '读取单个项目详情',
    description: '获取项目的规则、关联会话、关联无限画布、运行流水与产出物索引',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { projectId: 'string' },
  },
  {
    id: 'project.create',
    category: 'project',
    title: '新建创作项目',
    description: '创建新的项目空间与 project.json 持久化清单',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { name: 'string', description: 'optional string', rules: 'optional string', sopId: 'optional string' },
  },
  {
    id: 'project.update',
    category: 'project',
    title: '更新项目配置或规则',
    description: '修改项目名称、简介、项目级指令 rules 或默认 SOP 绑定',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { projectId: 'string', patch: 'object' },
  },
  {
    id: 'project.delete',
    category: 'project',
    title: '删除项目',
    description: '移除指定项目并将原归属会话/画布安全转入「未分组项目」',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { projectId: 'string' },
  },
  {
    id: 'project.attachSession',
    category: 'project',
    title: '归属会话到项目',
    description: '将指定创作会话移动或挂载到目标项目下',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { projectId: 'string', sessionId: 'string' },
  },
  {
    id: 'project.attachBoard',
    category: 'project',
    title: '归属无限画布到项目',
    description: '将指定无限画布挂载到目标项目下',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { projectId: 'string', boardId: 'string' },
  },

  // ───────── 会话与记忆 (P-06 / E-05) ─────────
  {
    id: 'session.list',
    category: 'session',
    title: '列出全部历史会话',
    description: '不截断地返回索引中的全部历史对话列表',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: {},
  },
  {
    id: 'session.create',
    category: 'session',
    title: '新建创作会话',
    description: '创建新会话并可选关联到当前活跃项目',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { title: 'optional string', projectId: 'optional string', sopId: 'optional string', sopName: 'optional string' },
  },
  {
    id: 'session.loadPage',
    category: 'session',
    title: '分页懒加载会话消息',
    description: '按 50 条/片机制从磁盘拉取指定偏移前的历史消息',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { sessionId: 'string', beforeIndex: 'optional number', limit: 'optional number' },
  },
  {
    id: 'session.compressMemory',
    category: 'session',
    title: '压缩早期对话记忆',
    description: '将 24 条上下文窗口以外的早期对话提炼为滚动摘要 memo（原分片保留）',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { sessionId: 'string', keepRecent: 'optional number' },
  },
  {
    id: 'session.delete',
    category: 'session',
    title: '删除创作会话',
    description: '删除指定会话及其消息分片',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { sessionId: 'string' },
  },

  // ───────── 专家画布 / SOP 工作流 (P-03 / X-24) ─────────
  {
    id: 'workflow.list',
    category: 'workflow',
    title: '列出全部 SOP 工作流',
    description: '获取内置与用户目录中的全部工作流模板',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: {},
  },
  {
    id: 'workflow.get',
    category: 'workflow',
    title: '读取 SOP 工作流完整定义',
    description: '按 sopId 或路径读取工作流节点与连线详情',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { sopId: 'optional string', sopPath: 'optional string' },
  },
  {
    id: 'workflow.createBlank',
    category: 'workflow',
    title: '创建空白自定义 SOP',
    description: '在用户工作流目录创建干净的空白工作流文件',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { name: 'string', category: 'optional string' },
  },
  {
    id: 'workflow.patchNodes',
    category: 'workflow',
    title: '增量局域修改 SOP 节点与连线',
    description: '在保持未改动节点坐标与配置不变的前提下，新增/修改/删除节点或连线',
    riskLevel: 'workspace_write',
    side: 'both',
    argsSchema: { sop: 'optional object', sopPath: 'optional string', operations: 'array', persist: 'optional boolean' },
  },
  {
    id: 'workflow.save',
    category: 'workflow',
    title: '保存 SOP 工作流到磁盘',
    description: '持久化写入用户工作流 .sop.json 文件',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { filePath: 'optional string', sop: 'object' },
  },

  // ───────── 无限画布 (P-02) ─────────
  {
    id: 'infinite.listBoards',
    category: 'infinite',
    title: '列出无限画布及节点',
    description: '读取所有无限画布列表，或包含指定画布的节点/连线概览',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { boardId: 'optional string' },
  },
  {
    id: 'infinite.renameBoard',
    category: 'infinite',
    title: '重命名无限画布',
    description: '更新指定无限画布的展示名称',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string', title: 'string' },
  },
  {
    id: 'infinite.deleteBoard',
    category: 'infinite',
    title: '删除无限画布',
    description: '删除指定无限画布并自动切回其余可用画板',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string' },
  },
  {
    id: 'infinite.addNode',
    category: 'infinite',
    title: '向无限画布新增卡片节点',
    description: '在无限画布上新增分镜图、视频卡、文字卡片或参考卡',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'optional string', node: 'object', projectId: 'optional string' },
  },
  {
    id: 'infinite.updateNode',
    category: 'infinite',
    title: '修改无限画布节点属性',
    description: '更新无限画布中指定卡片的提示词、标题、坐标或标签',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string', nodeId: 'string', patch: 'object' },
  },
  {
    id: 'infinite.deleteNode',
    category: 'infinite',
    title: '删除无限画布节点',
    description: '从无限画布中删除指定节点及其关联连线',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string', nodeId: 'string' },
  },
  {
    id: 'infinite.connectNodes',
    category: 'infinite',
    title: '连接无限画布节点',
    description: '在无限画布两个卡片节点之间建立依赖/参考连线',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string', sourceNodeId: 'string', targetNodeId: 'string', label: 'optional string' },
  },
  {
    id: 'infinite.generateNode',
    category: 'infinite',
    title: '触发无限画布节点真生成',
    description: '调用生图或动态图转视频引擎，在指定节点产出本地高清图或 MP4',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { boardId: 'string', nodeId: 'string', mode: 'image|video', prompt: 'optional string', cameraMove: 'optional string' },
  },
  {
    id: 'infinite.readNodeResult',
    category: 'infinite',
    title: '读取无限画布节点产物',
    description: '查询无限画布指定节点（或整张画布）最新的生成状态与图片/视频文件路径',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { boardId: 'string', nodeId: 'optional string' },
  },

  // ───────── 工作流运行监控与产物检索 (P-04 / X-25) ─────────
  {
    id: 'run.list',
    category: 'run',
    title: '列出工作流运行记录',
    description: '获取历史与当前运行中的工作流状态快照清单',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { limit: 'optional number' },
  },
  {
    id: 'run.getStatus',
    category: 'run',
    title: '查询工作流运行实时状态',
    description: '返回运行进度、各节点状态、当前卡在哪一步/是否等待人工审核',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { runId: 'string' },
  },
  {
    id: 'run.getOutputs',
    category: 'run',
    title: '读取工作流节点全量输出',
    description: '完整读取一次运行中某个或全部节点的产出文本、分镜、媒体文件路径与成片地址',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: { runId: 'string', nodeId: 'optional string' },
  },
  {
    id: 'run.cancel',
    category: 'run',
    title: '中止运行中的工作流',
    description: '停止指定的后台 SOP 运行实例',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { runId: 'string' },
  },
  {
    id: 'run.resumeReview',
    category: 'run',
    title: '人工审核通过或打回重做',
    description: '在审核卡点处推进到下一步，或携带修改意见回跳指定前置节点重做',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { runId: 'string', editedOutput: 'object' },
  },

  // ───────── 系统设置 ─────────
  {
    id: 'settings.getState',
    category: 'settings',
    title: '读取应用完整配置状态',
    description: '读取脱敏后的模型配置、UI 偏好、扩展与项目状态',
    riskLevel: 'safe',
    side: 'main',
    argsSchema: {},
  },
  {
    id: 'settings.updateUiPrefs',
    category: 'settings',
    title: '更新界面与偏好设置',
    description: '持久化保存主题、思考显示深度、字体字号或团队偏好',
    riskLevel: 'workspace_write',
    side: 'main',
    argsSchema: { uiPrefs: 'object' },
  },
];

const COMMAND_MAP = new Map(COMMAND_REGISTRY.map((c) => [c.id, c]));

function getCommandDescriptor(commandId) {
  return COMMAND_MAP.get(String(commandId || '').trim()) || null;
}

function listCommandDescriptors(category = '') {
  if (!category) return COMMAND_REGISTRY.slice();
  return COMMAND_REGISTRY.filter((c) => c.category === category);
}

module.exports = {
  COMMAND_REGISTRY,
  COMMAND_MAP,
  getCommandDescriptor,
  listCommandDescriptors,
};
