'use strict';
/**
 * 主进程 IPC 通道域：collab
 */
function registerCollabIpc(ctx) {
  const {
    ipcMain,
    discoverLanRooms,
    lanHost,
    collabClient,
  } = ctx;

  ipcMain.handle('collab:getStatus', () => ({
    host: lanHost.getHostStatus(),
    client: collabClient.getStatus(),
  }));

  ipcMain.handle('collab:startLanHost', async (_event, { port, roomCode, roomName, memberName, memberRole } = {}) => {
    const hostInfo = await lanHost.startHost({
      port: Number(port) || 19620,
      roomCode: String(roomCode || '').trim(),
      roomName: roomName || '造物局域网协作房',
      hostMemberName: memberName || '房主编导',
    });
    // 房主本机自动接入该局域网房间
    const clientRes = await collabClient.connect({
      baseUrl: hostInfo.localUrl,
      roomCode: hostInfo.roomCode,
      memberName: memberName || '房主编导',
      memberRole: memberRole || '总编导 / 流程负责人',
    });
    return { host: hostInfo, client: clientRes };
  });

  ipcMain.handle('collab:stopLanHost', async () => {
    collabClient.disconnect();
    const host = await lanHost.stopHost();
    return { host, client: collabClient.getStatus() };
  });

  ipcMain.handle('collab:discoverLanRooms', async () => discoverLanRooms(1300));

  ipcMain.handle('collab:connect', async (_event, payload = {}) => {
    const res = await collabClient.connect(payload);
    return { host: lanHost.getHostStatus(), client: res };
  });

  ipcMain.handle('collab:disconnect', () => {
    collabClient.disconnect();
    return { host: lanHost.getHostStatus(), client: collabClient.getStatus() };
  });

  ipcMain.handle('collab:saveRole', (_event, role) => collabClient.saveRole(role));
  ipcMain.handle('collab:publishSop', (_event, sop) => collabClient.publishSop(sop));
  ipcMain.handle('collab:submitTask', (_event, { taskId, editedOutput, rejected, comment } = {}) => (
    collabClient.submitTask(taskId, { editedOutput, rejected, comment })
  ));

}

module.exports = { registerCollabIpc };
