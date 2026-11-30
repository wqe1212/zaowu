# 造物企业私有协同服务器（`zaowu-server`）

面向团队版与企业版的开源私有部署服务端（Apache-2.0 协议），与造物桌面客户端「局域网主机模式」共用 100% 同构实时协同协议：
- 海量自定义企业岗位角色与权限表
- 团队共享固定 SOP 工作流发布与同步
- 流程节点到达自定义岗位/审批卡点时实时向对应同事推送待办卡片
- 素材图、投流 CSV、1080P 成片多成员互传同步

## 快速启动

### 方式一：Node.js 直接启动（无需编译 C++ 扩展）
```bash
cd zaowu-server
npm install --omit=dev
ZAOWU_ROOM_CODE=YOUR-SECRET PORT=19620 npm start
```

### 方式二：Docker Compose 一键部署
```bash
cd zaowu-server
docker compose up -d
```

启动后在造物桌面端「协同 → 团队私有服务器模式」填入服务器地址（如 `http://192.168.1.100:19620`）与口令即可全员接入。
