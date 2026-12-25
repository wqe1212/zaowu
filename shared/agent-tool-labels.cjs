'use strict';
/**
 * 造物 Agent 工具统一中文名称映射（前后端共用）。
 * 确保时间轴、权限审批卡与设置面板在任意情况下均展示可读中文名，不裸露内部英文工具标识。
 */

const TOOL_CATEGORY_LABELS = {
  ask_user_choices: '动态澄清问答卡',
  present_production_plan: '拍摄制作计划确认卡',
  save_sop: '保存团队 SOP 表单',
  publish_plan_steps: '任务规划',
  inspect_workspace: '工作区盘点',
  read_file: '读取文件',
  list_directory: '列出目录',
  search_files: '搜索文件与内容',
  edit_file: '精确编辑文件',
  read_external_context: '外部资料抓取',
  design_or_patch_sop: 'SOP 蓝图设计',
  patch_workflow_nodes: '专家画布增量修改',
  create_blank_sop: '新建 SOP',
  render_text_creative_video: '大模型代码动效渲染',
  record_web_video: '网页自动化录屏',
  render_poster_png: '海报渲染导出',
  execute_workflow_run: '工作流执行调度',
  install_or_create_extension: '热扩展管理',
  workspace_file_write: '沙盒与源码写入',
  run_shell_command: '命令行工具',
  infinite_create_board: '新建画布',
  infinite_organize_board: '画布分类',
  infinite_switch_board: '切换画布',
  infinite_rename_board: '画布改名',
  infinite_list_boards_and_nodes: '无限画布盘点',
  infinite_add_node: '无限画布建卡',
  infinite_update_node: '无限画布改卡',
  infinite_delete_node: '无限画布删卡',
  infinite_connect_nodes: '无限画布连线',
  infinite_generate_node: '无限画布生成',
  infinite_read_node_result: '无限画布读产物',
  infinite_build_storyboard: '无限画布建故事板',
  infinite_auto_layout: '无限画布整理排版',
  get_workflow_run_status: '运行进度监控',
  read_workflow_run_outputs: '节点产出全量读取',
  generate_media: '模型生图/生视频直出',
  synthesize_procedural_bgm: '程序化卡点 BGM 合成',
  capture_app_screen_recording: '真实界面自动录屏与缩放聚焦',
  compose_final_video_from_assets: '多轨音频与 FFmpeg 1080P 成片合成',
  tts_list_cast: '角色音色表读取',
  tts_upsert_cast_voice: '角色音色绑定',
  tts_preview_voice: '角色音色试听',
  tts_synthesize_shot: '按角色音色合成分镜配音',
  zaowu_live_artifact_create: '创建活交互设计产物',
  zaowu_live_artifact_list: '列出活交互设计产物',
  zaowu_live_artifact_update: '增量更新设计产物',
  zaowu_live_artifact_refresh: '刷新设计产物并同步品牌套件',
  zaowu_design_touch_edit_queue: '应用局部点选修改队列',
  zaowu_brand_kit_get: '读取品牌设计系统套件',
  zaowu_brand_kit_update: '更新品牌设计系统与字幕规范',
  zaowu_timeline_get: '读取多轨剪辑时间线',
  zaowu_timeline_mutate: '编辑剪辑时间线片段',
  zaowu_timeline_preflight: '时间线缺素材预检',
  zaowu_timeline_export: '导出时间线非编工程与成片',
  zaowu_director_grid9_previs: '9 宫格构图预演与审批门禁',
  zaowu_character_turnaround_lock: '角色三视图锁角锚点',
  zaowu_external_handoff_prepare: '发起合规外部网页会员接力',
  zaowu_external_handoff_ingest: '回流外部网页产出并绑定卡片',
  zaowu_skills_list: '列出声明式垂直创作技能',
  zaowu_skills_invoke: '调用垂直导演创作技能',
  design_fetch_reference_url: '抓取参考网页上下文',
  design_create_artifact: '创建设计活产物',
  design_patch_element: '定点局部精修元素',
  design_apply_tweaks: '应用全局令牌微调',
  design_self_review: '五维视觉质量审计',
  design_export_handoff: '导出交付产物',
  design_ask_clarification: '发起方向确认',
  skill_list: '列出可用技能包',
  skill_search_data: '检索技能知识表',
  skill_read_ref: '读取技能参考文档',
  skill_run_script: '受控运行技能脚本',
};

const TOOL_ALIAS_LABELS = {
  generate_media_with_member: '模型生图/生视频直出',
};

function getToolDisplayLabel(toolName = '', explicitLabel = '') {
  const rawName = String(toolName || '').trim();
  const explicit = String(explicitLabel || '').trim();
  if (explicit && explicit !== rawName) {
    return explicit;
  }
  if (rawName && TOOL_CATEGORY_LABELS[rawName]) {
    return TOOL_CATEGORY_LABELS[rawName];
  }
  if (rawName && TOOL_ALIAS_LABELS[rawName]) {
    return TOOL_ALIAS_LABELS[rawName];
  }
  if (/[\u4e00-\u9fff]/.test(rawName)) {
    return rawName;
  }
  return '扩展工具操作';
}

module.exports = {
  TOOL_CATEGORY_LABELS,
  TOOL_ALIAS_LABELS,
  getToolDisplayLabel,
};
