'use strict';
/**
 * 通用情绪短片母题库（离线与对标参考真源）。
 * 只沉淀可复用的三幕情绪结构，不绑定任何具体片名、台词或馆藏资料。
 */

const MOTIFS = [
  {
    id: 'family-warmth',
    title: '家庭日常关怀',
    durationSec: 45,
    keywords: ['家庭', '父母', '老人', '关怀', '陪伴', '电话', '回家', '亲情', '牵挂'],
    propAnchor: '一盏留到深夜的灯（日常物件承载牵挂）',
    quotes: [
      '一句日常问候，比宏大告白更有力量。',
    ],
    beatSheet: [
      { time: '00:01–00:12', beat: '建立平凡日常：用一个重复多年的小动作，交代人物之间不善表达却稳定的牵挂。' },
      { time: '00:13–00:28', beat: '细节递进：同一动作在另一个时间点再次出现，让观众先于人物察觉情感变化。' },
      { time: '00:29–00:45', beat: '克制收束：不喊口号，用一个回应动作或一句家常话完成情绪闭环。' },
    ],
    writingRule: '用生活动作代替说教，让细节自己说话，结尾留白给观众。',
  },
  {
    id: 'daily-object-heritage',
    title: '日常器物传承',
    durationSec: 60,
    keywords: ['器物', '餐桌', '传承', '习惯', '团圆', '长辈', '家风', '旧物'],
    propAnchor: '一件被反复使用的旧物（时间留在上面的痕迹）',
    quotes: [
      '东西用久了会有脾气，人相处久了会有默契。',
    ],
    beatSheet: [
      { time: '00:01–00:18', beat: '起兴：从一件寻常器物的使用动作切入，带出人物关系与年代质感。' },
      { time: '00:19–00:42', beat: '多场景并置：不同人物在同一器物上重复相似动作，堆叠生活细节与共同记忆。' },
      { time: '00:43–01:00', beat: '主题点睛：把器物交到下一个人手里，用动作完成传承，不额外解释。' },
    ],
    writingRule: '让同一个日常器物串联不同人物与年代，用高频真细节取代宏大抒情。',
  },
  {
    id: 'stranger-kindness',
    title: '陌生人善意互助',
    durationSec: 60,
    keywords: ['陌生人', '善意', '互助', '感谢', '帮助', '温暖', '志愿者'],
    propAnchor: '一次不留姓名的伸手（善意的具体动作）',
    quotes: [
      '有些谢谢，来不及问名字。',
    ],
    beatSheet: [
      { time: '00:00–00:18', beat: '困境引入：展现人物在具体小事上的无助与等待，不刻意放大苦难。' },
      { time: '00:19–00:42', beat: '善意托举：一个普通人不求回报地伸手，镜头停留在动作而非身份。' },
      { time: '00:43–01:00', beat: '克制致谢：不追问姓名，用一句轻声感谢或一个回望完成情绪落点。' },
    ],
    writingRule: '不神化好人，拍出普通人默默做了一件实在小事带来的长尾暖意。',
  },
  {
    id: 'rural-companionship',
    title: '乡村陪伴与守望',
    durationSec: 60,
    keywords: ['乡村', '留守', '儿童', '老人', '思念', '守望', '陪伴', '村口'],
    propAnchor: '一盏乡村夜灯与反复张望村口的眼神',
    quotes: [
      '灯亮着，就还有人等。',
    ],
    beatSheet: [
      { time: '00:00–00:30', beat: '日常反衬孤单：用轻柔环境声托住独自生活、自己照顾自己的日常细节。' },
      { time: '00:31–00:48', beat: '缺席的对比：本该有人在场的瞬间，镜头只拍空座椅、旧电话或多摆的一副碗筷。' },
      { time: '00:49–01:01', beat: '温和落版：提出一个可执行的陪伴或联系建议，不居高临下。' },
    ],
    writingRule: '避免居高临下地展示苦难，聚焦“本该有人在场却空了一席”的细节留白。',
  },
];

function findMotif(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return MOTIFS[0];
  let best = MOTIFS[0];
  let bestScore = -1;
  for (const m of MOTIFS) {
    let score = 0;
    if (m.title.toLowerCase().includes(q) || q.includes(m.id)) score += 10;
    for (const kw of m.keywords) {
      if (q.includes(kw.toLowerCase())) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

module.exports = { MOTIFS, findMotif };
