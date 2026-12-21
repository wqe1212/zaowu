import React, { useState, useEffect } from 'react';
import { ZwIcon } from '../Icons.jsx';
import { ZwSelect } from '../ui/index.js';

export default function TeamCollabPage({
  initialTeamTab = 'connect',
  appState,
  collabState,
  activeSop,
  onSaveTeamCollab,
  onRefreshCollab,
  onUseSharedSop,
  onClose,
}) {
  const [teamTab, setTeamTab] = useState(initialTeamTab || 'connect');
  const [teamForm, setTeamForm] = useState(appState?.teamCollab || {});
  const [roomName, setRoomName] = useState('造物团队协作空间');
  const [lanRooms, setLanRooms] = useState([]);
  const [scanningLan, setScanningLan] = useState(false);
  const [teamBusy, setTeamBusy] = useState('');
  const [teamErr, setTeamErr] = useState('');
  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleGroup, setNewRoleGroup] = useState('自定义业务组');
  const [newRoleApprove, setNewRoleApprove] = useState(true);
  const [taskEdits, setTaskEdits] = useState({});

  useEffect(() => {
    if (initialTeamTab) setTeamTab(initialTeamTab);
  }, [initialTeamTab]);

  const hostStatus = collabState?.host || { running: false };
  const clientStatus = collabState?.client || { connected: false };
  const snapshot = clientStatus.snapshot || {};
  const members = snapshot.members || [];
  const roles = snapshot.roles || [];
  const tasks = snapshot.tasks || [];
  const runs = snapshot.runs || [];
  const sharedSops = snapshot.sharedSops || [];
  const pendingTasks = tasks.filter((t) => t.status === 'pending');
  const teamMode = teamForm.mode || 'lan';
  const myRole = teamForm.memberRole || clientStatus.connInfo?.memberRole || '总编导 / 流程负责人';
  const baseUrlForAssets = (clientStatus.connInfo?.baseUrl || '').replace(/\/+$/, '');

  const handleStartLanHost = async () => {
    setTeamErr('');
    setTeamBusy('正在开启局域网协作房...');
    try {
      await onSaveTeamCollab?.({ ...teamForm, mode: 'lan' });
      const res = await window.zaowuAPI.startLanHost({
        port: Number(teamForm.lanHostPort) || 19620,
        roomCode: String(teamForm.lanRoomCode || '').trim(),
        roomName,
        memberName: teamForm.memberName || '房主编导',
        memberRole: myRole,
      });
      if (res?.host?.roomCode && res.host.roomCode !== teamForm.lanRoomCode) {
        const nextTeam = { ...teamForm, mode: 'lan', lanRoomCode: res.host.roomCode };
        setTeamForm(nextTeam);
        await onSaveTeamCollab?.(nextTeam);
      }
      await onRefreshCollab?.();
      setTeamBusy(`局域网房已开启并接入：${res?.host?.primaryUrl}`);
    } catch (err) {
      setTeamErr(err?.message || '开启局域网主机失败');
      setTeamBusy('');
    }
  };

  const handleStopLanHost = async () => {
    setTeamErr('');
    await window.zaowuAPI.stopLanHost();
    await onRefreshCollab?.();
    setTeamBusy('已关闭局域网主机房间');
  };

  const handleScanLan = async () => {
    setScanningLan(true);
    setTeamErr('');
    try {
      const found = await window.zaowuAPI.discoverLanRooms();
      setLanRooms(found || []);
      if (!found || found.length === 0) {
        setTeamBusy('未扫描到其他主机房，可直接开启本机作房主或手动填入局域网地址');
      }
    } finally {
      setScanningLan(false);
    }
  };

  const handleConnectCollab = async (overrideUrl) => {
    setTeamErr('');
    setTeamBusy('正在接入团队协同空间...');
    try {
      const targetUrl = overrideUrl || teamForm.serverUrl;
      await onSaveTeamCollab?.({ ...teamForm, ...(overrideUrl ? { serverUrl: overrideUrl } : {}) });
      await window.zaowuAPI.connectCollab({
        baseUrl: targetUrl,
        roomCode: String(teamForm.lanRoomCode || '').trim(),
        memberName: teamForm.memberName || '协作同事',
        memberRole: myRole,
      });
      await onRefreshCollab?.();
      setTeamBusy(`已连接至团队空间：${targetUrl}`);
    } catch (err) {
      setTeamErr(err?.message || '接入团队空间失败');
      setTeamBusy('');
    }
  };

  const handleDisconnectCollab = async () => {
    await window.zaowuAPI.disconnectCollab();
    await onRefreshCollab?.();
    setTeamBusy('已断开协同连接');
  };

  const handleAddRole = async (e) => {
    e.preventDefault();
    if (!newRoleName.trim()) return;
    setTeamErr('');
    try {
      await window.zaowuAPI.saveCollabRole({
        name: newRoleName.trim(),
        group: newRoleGroup.trim() || '自定义组',
        canApproveReview: newRoleApprove,
        canClaimTask: true,
        canRunSop: true,
      });
      setNewRoleName('');
      await onRefreshCollab?.();
      setTeamBusy('已添加到团队岗位字典');
    } catch (err) {
      setTeamErr(err?.message || '添加岗位失败');
    }
  };

  const handleSubmitTask = async (task, rejected = false) => {
    setTeamErr('');
    try {
      const editedText = taskEdits[task.taskId];
      let editedOutput = task.payload || {};
      if (typeof editedText === 'string' && editedText.trim()) {
        if (editedOutput.endingLine !== undefined) {
          editedOutput = { ...editedOutput, endingLine: editedText.trim() };
        } else {
          editedOutput = { ...editedOutput, reviewNote: editedText.trim(), approved: !rejected };
        }
      }
      await window.zaowuAPI.submitCollabTask({
        taskId: task.taskId,
        editedOutput,
        rejected,
        comment: rejected ? '已退回修改' : '已审核通过并交棒',
      });
      await onRefreshCollab?.();
      setTeamBusy(rejected ? '已退回该任务' : '已确认提交，正在自动流转下一岗位');
    } catch (err) {
      setTeamErr(err?.message || '提交待办失败');
    }
  };

  return (
    <div>
      <h3>
        团队与企业协作
        <span className={`zw-badge ${clientStatus.connected ? 'ok' : ''}`}>
          {clientStatus.connected ? `已在线（${members.length} 人）` : '未联机'}
        </span>
      </h3>
      <div className="sub">团队局域网开房直连 / 开源私有服务器 zaowu-server 协同中心。</div>

      <div className="zw-tabs2">
        <button type="button" className={teamTab === 'connect' ? 'on' : ''} onClick={() => setTeamTab('connect')}>
          接入方式与成员 ({members.length})
        </button>
        <button type="button" className={teamTab === 'tickets' ? 'on' : ''} onClick={() => setTeamTab('tickets')}>
          岗位待办交棒 ({pendingTasks.length})
        </button>
        <button type="button" className={teamTab === 'roles' ? 'on' : ''} onClick={() => setTeamTab('roles')}>
          岗位字典 ({roles.length})
        </button>
        <button type="button" className={teamTab === 'runs' ? 'on' : ''} onClick={() => setTeamTab('runs')}>
          进度看板与共享 SOP ({runs.length})
        </button>
      </div>

      {teamTab === 'connect' && (
        <>
          <div className="zw-lay">
            <button
              type="button"
              className={`zw-lay-o${teamMode === 'lan' ? ' on' : ''}`}
              onClick={() => setTeamForm({ ...teamForm, mode: 'lan' })}
            >
              <span className="zw-badge">零运维直连</span>
              <b>局域网直连模式</b>
              <span>同 WiFi / 内网由任一台电脑直接作房主开房，其余成员自动发现并凭口令加入。</span>
            </button>
            <button
              type="button"
              className={`zw-lay-o${teamMode === 'server' ? ' on' : ''}`}
              onClick={() => setTeamForm({ ...teamForm, mode: 'server' })}
            >
              <span className="zw-badge">开源自建服务端</span>
              <b>团队私有服务器模式</b>
              <span>连接企业私有部署的开源 zaowu-server（Node / Docker），支持跨网段与长期沉淀。</span>
            </button>
          </div>

          <div className="zw-grid2 u-mt12">
            <div className="zw-fld">
              <label>我的团队称呼</label>
              <input
                type="text"
                className="zw-inp"
                value={teamForm.memberName || ''}
                onChange={(e) => setTeamForm({ ...teamForm, memberName: e.target.value })}
                placeholder="例如：张编导"
              />
            </div>
            <div className="zw-fld">
              <label>我本次认领的岗位角色</label>
              <div className="zw-inline u-wrap">
                <input
                  type="text"
                  className="zw-inp"
                  value={teamForm.memberRole || ''}
                  onChange={(e) => setTeamForm({ ...teamForm, memberRole: e.target.value })}
                  placeholder="如：编导审核 / 法务终审"
                />
                {roles.length > 0 && (
                  <ZwSelect
                    value={roles.some((r) => r.name === teamForm.memberRole) ? teamForm.memberRole : ''}
                    onValueChange={(nextRole) => {
                      if (nextRole) setTeamForm({ ...teamForm, memberRole: nextRole });
                    }}
                    placeholder="快捷选岗"
                    size="sm"
                    ariaLabel="快捷选择团队岗位角色"
                    options={roles.map((r) => ({ value: r.name, label: r.name, desc: r.group }))}
                  />
                )}
              </div>
            </div>
          </div>

          {teamMode === 'lan' ? (
            <div className="zw-box u-mt12">
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>协作房间名称</label>
                  <input type="text" className="zw-inp" value={roomName} onChange={(e) => setRoomName(e.target.value)} />
                </div>
                <div className="zw-fld">
                  <label>房间口令与端口</label>
                  <div className="zw-inline">
                    <input
                      type="text"
                      className="zw-inp zw-mono"
                      value={teamForm.lanRoomCode ?? ''}
                      onChange={(e) => setTeamForm({ ...teamForm, lanRoomCode: e.target.value })}
                      placeholder="留空自动生成随机口令"
                    />
                    <input
                      type="text"
                      className="zw-inp zw-mono"
                      style={{ maxWidth: 88 }}
                      value={teamForm.lanHostPort || 19620}
                      onChange={(e) => setTeamForm({ ...teamForm, lanHostPort: Number(e.target.value) || 19620 })}
                    />
                  </div>
                </div>
              </div>

              <div className="zw-inline u-mt10 u-wrap">
                {hostStatus.running ? (
                  <button type="button" className="zw-btn sm danger" onClick={handleStopLanHost}>
                    关闭本机局域网房
                  </button>
                ) : (
                  <button type="button" className="zw-btn sm pri" onClick={handleStartLanHost}>
                    <ZwIcon name="play" size={13} />
                    <span>本机作房主 · 一键开局域网房</span>
                  </button>
                )}
                <button type="button" className="zw-btn sm" onClick={handleScanLan} disabled={scanningLan}>
                  <ZwIcon name="refresh-cw" size={13} />
                  <span>{scanningLan ? '正在扫描（UDP 19621）...' : '扫描同网段房间'}</span>
                </button>
              </div>

              {hostStatus.running && (
                <div className="zw-kv u-mt10">
                  <span className="zw-badge ok">房主已开启</span>
                  <span>地址：<span className="zw-code">{hostStatus.primaryUrl}</span>（口令：{hostStatus.roomCode || '无'}）</span>
                </div>
              )}

              {lanRooms.length > 0 && (
                <div className="u-mt10">
                  {lanRooms.map((r) => (
                    <div key={r.url} className="zw-atom">
                      <div>
                        <b>{r.roomName}</b>
                        <span>房主 {r.hostMemberName} · {r.url}</span>
                      </div>
                      <button type="button" className="zw-btn sm pri" onClick={() => handleConnectCollab(r.url)}>
                        加入此房
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="zw-inline u-mt10">
                <input
                  type="text"
                  className="zw-inp zw-mono"
                  value={teamForm.serverUrl || ''}
                  onChange={(e) => setTeamForm({ ...teamForm, serverUrl: e.target.value })}
                  placeholder="或手动填入同事提供的局域网地址 http://192.168.1.25:19620"
                />
                <button type="button" className="zw-btn sm" onClick={() => handleConnectCollab()}>
                  连接加入
                </button>
              </div>
            </div>
          ) : (
            <div className="zw-box u-mt12">
              <div className="zw-grid2">
                <div className="zw-fld">
                  <label>团队私有服务器地址（开源 zaowu-server）</label>
                  <input
                    type="text"
                    className="zw-inp zw-mono"
                    value={teamForm.serverUrl || ''}
                    onChange={(e) => setTeamForm({ ...teamForm, serverUrl: e.target.value })}
                    placeholder="http://192.168.1.100:19620"
                  />
                </div>
                <div className="zw-fld">
                  <label>团队空间口令</label>
                  <input
                    type="password"
                    className="zw-inp zw-mono"
                    value={teamForm.lanRoomCode ?? ''}
                    onChange={(e) => setTeamForm({ ...teamForm, lanRoomCode: e.target.value })}
                    placeholder="输入房主提供的空间口令"
                  />
                </div>
              </div>
              <div className="zw-inline u-mt10 u-wrap">
                {clientStatus.connected ? (
                  <button type="button" className="zw-btn sm danger" onClick={handleDisconnectCollab}>
                    断开服务器连接
                  </button>
                ) : (
                  <button type="button" className="zw-btn sm pri" onClick={() => handleConnectCollab()}>
                    <ZwIcon name="check" size={13} />
                    <span>连接私有服务器</span>
                  </button>
                )}
                <span className="zw-note">部署命令：<span className="zw-code">ZAOWU_ROOM_CODE=YOUR-SECRET PORT=19620 npm start</span></span>
              </div>
            </div>
          )}

          <h4><ZwIcon name="users" size={15} />当前在线团队成员（{members.length}）</h4>
          {members.length === 0 ? (
            <div className="zw-note">请先开启局域网房或连接私有服务器。</div>
          ) : (
            <table className="zw-tbl">
              <thead>
                <tr><th>成员</th><th>岗位</th><th>状态</th></tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.memberId}>
                    <td>{m.name}</td>
                    <td>{m.roleLabel}</td>
                    <td><span className="zw-badge ok">在线</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {teamTab === 'tickets' && (
        <div>
          <div className="zw-note u-mb10">
            流程卡在指定岗位时，全网在线同事实时同步接收，与侧栏「待我处理」完全联动。
          </div>
          {!clientStatus.connected ? (
            <div className="zw-note">请先在「接入方式与成员」开启局域网房或连接私有服务器。</div>
          ) : tasks.length === 0 ? (
            <div className="zw-note">暂无流转工单。流程遇到审核卡点即会自动推送到这里。</div>
          ) : (
            tasks.map((t) => {
              const isMine = t.requiredRole === myRole;
              const defaultVal = t.payload?.endingLine || JSON.stringify(t.payload || {}, null, 2);
              return (
                <div key={t.taskId} className={`zw-ticket${t.status !== 'pending' ? ' done' : ''}`}>
                  <div className="zw-ticket-main">
                    <div className="u-flex u-jb u-g8 u-ac">
                      <b>{t.sopName} · {t.nodeTitle}{isMine && t.status === 'pending' ? '（指派给我）' : ''}</b>
                      <span className={`zw-badge ${t.status === 'pending' ? 'warn' : 'ok'}`}>
                        {t.status === 'pending' ? '待处理' : '已完成'}
                      </span>
                    </div>
                    <span className="zw-note">
                      要求岗位：{t.requiredRole} · 发起人：{t.initiatorName}{t.assigneeName ? ` · 处理人：${t.assigneeName}` : ''}
                    </span>
                    {t.status === 'pending' && (
                      <>
                        <textarea
                          rows={3}
                          className="zw-ta"
                          value={taskEdits[t.taskId] ?? defaultVal}
                          onChange={(e) => setTaskEdits({ ...taskEdits, [t.taskId]: e.target.value })}
                        />
                        <div className="zw-inline">
                          <button type="button" className="zw-btn sm pri" onClick={() => handleSubmitTask(t, false)}>
                            确认提交并流转下一岗位
                          </button>
                          <button type="button" className="zw-btn sm ghost danger" onClick={() => handleSubmitTask(t, true)}>
                            退回修改
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {teamTab === 'roles' && (
        <div>
          <div className="zw-note u-mb10">支持无限添加公司内部各部门岗位角色。</div>
          {clientStatus.connected ? (
            <>
              <form className="zw-inline u-mb12 u-wrap" onSubmit={handleAddRole}>
                <input
                  type="text"
                  className="zw-inp"
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                  placeholder="新岗位名，如：华东区投流复盘师"
                  style={{ maxWidth: 260 }}
                />
                <input
                  type="text"
                  className="zw-inp"
                  value={newRoleGroup}
                  onChange={(e) => setNewRoleGroup(e.target.value)}
                  placeholder="所属部门分组"
                  style={{ maxWidth: 160 }}
                />
                <label className="zw-note u-iflex u-g6 u-ac">
                  <input type="checkbox" checked={newRoleApprove} onChange={(e) => setNewRoleApprove(e.target.checked)} />
                  <span>有审核拍板权</span>
                </label>
                <button type="submit" className="zw-btn sm">
                  <ZwIcon name="plus" size={13} />
                  <span>添加</span>
                </button>
              </form>
              <table className="zw-tbl">
                <thead><tr><th>岗位</th><th>部门</th><th>权限</th><th /></tr></thead>
                <tbody>
                  {roles.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>{r.group}</td>
                      <td>
                        <span className={`zw-badge ${r.canApproveReview ? 'acc' : ''}`}>
                          {r.canApproveReview ? '有审核拍板权' : '岗位执行'}
                        </span>
                      </td>
                      <td className="u-tr">
                        {myRole === r.name ? (
                          <span className="zw-badge ok">我的角色</span>
                        ) : (
                          <button
                            type="button"
                            className="zw-btn sm ghost"
                            onClick={() => {
                              setTeamForm({ ...teamForm, memberRole: r.name });
                              onSaveTeamCollab?.({ ...teamForm, memberRole: r.name });
                            }}
                          >
                            设为我的角色
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div className="zw-note">接入局域网房或团队服务器后即可管理和同步全团队自定义岗位。</div>
          )}
        </div>
      )}

      {teamTab === 'runs' && (
        <div>
          <h4 style={{ marginTop: 0, justifyContent: 'space-between' }}>
            <span>团队共享固定 SOP 库（{sharedSops.length}）</span>
            <button
              type="button"
              className="zw-btn sm pri"
              disabled={!clientStatus.connected || !activeSop}
              onClick={async () => {
                if (!activeSop) return;
                await window.zaowuAPI.publishCollabSop(activeSop);
                await onRefreshCollab?.();
                setTeamBusy(`已向全员发布固定 SOP「${activeSop.meta?.name}」`);
              }}
            >
              <ZwIcon name="users" size={13} />
              <span>将当前画布发布给全员</span>
            </button>
          </h4>
          {sharedSops.length === 0 ? (
            <div className="zw-note">尚未发布团队共享工作流。</div>
          ) : (
            sharedSops.map((s) => (
              <div key={s.sopId} className="zw-srow">
                <div className="l">
                  <b>{s.category} · {s.name}</b>
                  <span>发布人：{s.publishedBy}</span>
                </div>
                <div className="r">
                  <button
                    type="button"
                    className="zw-btn sm ghost"
                    onClick={() => { onUseSharedSop?.(s.sop); onClose?.(); }}
                  >
                    套用此 SOP
                  </button>
                </div>
              </div>
            ))
          )}

          <h4>全员实时运行进度看板（{runs.length} 条记录）</h4>
          {runs.length === 0 ? (
            <div className="zw-note">暂无团队运行工单记录。</div>
          ) : (
            runs.map((r) => (
              <div key={r.runId} className="zw-box u-mb8">
                <div className="zw-inline u-jb">
                  <b>{r.sopName} · 发起人：{r.initiatorName}</b>
                  <span className={`zw-badge ${r.status === 'completed' ? 'ok' : 'warn'}`}>
                    {r.status === 'completed' ? '已成片' : r.activeNodeTitle || r.status}
                  </span>
                </div>
                {r.finalAssetId && baseUrlForAssets && (
                  <video
                    controls
                    src={`${baseUrlForAssets}/api/collab/assets/${r.finalAssetId}`}
                    style={{ width: '100%', maxHeight: 200, marginTop: 8, borderRadius: 8 }}
                  />
                )}
              </div>
            ))
          )}
        </div>
      )}

      {(teamBusy || teamErr) && (
        <div className="zw-kv u-mt12">
          <span className={`zw-badge ${teamErr ? 'err' : 'ok'}`}>{teamErr ? '错误' : '状态'}</span>
          <span>{teamErr || teamBusy}</span>
        </div>
      )}
    </div>
  );
}
