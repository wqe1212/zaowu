'use strict';
/**
 * 造物内置通用情绪短片母题库（原创结构模板，不含任何真实作品片名、台词或品牌）。
 * 用于纯文本离线保底与「没有外部资料」时的三幕节奏参考，不冒充真实影视案例。
 */

const MOTIFS = [
  {
    id: 'waiting-light',
    title: '等待与回应 · 三幕结构',
    durationSec: 30,
    keywords: ['等待', '回家', '灯', '家人', '夜晚', '陪伴', '牵挂', '加班'],
    propAnchor: '一盏留到深夜的灯（用可见的小物承载等待）',
    quotes: [],
    beatSheet: [
      { time: '00:00-00:08', beat: '日常细节开场：拍一个人反复看时间、把饭菜重新热一遍等具体动作，不解释情绪。' },
      { time: '00:09-00:20', beat: '情绪转折：门锁响动或手机亮起，等待的人没有扑上去，只是把灯往前推了推。' },
      { time: '00:21-00:30', beat: '温暖留白：两个人坐下吃饭，镜头落在还亮着的灯与一句极轻的日常对白。' },
    ],
    writingRule: '不喊“家人最重要”，让等待的动作自己说话；结尾留一句生活化对白，不写口号。',
  },
  {
    id: 'small-gesture',
    title: '小事与心意 · 三幕结构',
    durationSec: 30,
    keywords: ['早餐', '礼物', '雨伞', '照顾', '细节', '生活', '温柔', '心意'],
    propAnchor: '一件被悄悄准备好的日常小物（早餐、伞、便签）',
    quotes: [],
    beatSheet: [
      { time: '00:00-00:08', beat: '日常细节开场：清晨忙乱的厨房或玄关，主角只顾着赶时间。' },
      { time: '00:09-00:20', beat: '情绪转折：主角发现包里多出的一份早餐或一把伞，愣了一秒。' },
      { time: '00:21-00:30', beat: '温暖留白：主角没有说谢谢，只是把这份心意继续递给下一个人。' },
    ],
    writingRule: '把善意拍成可复制的小动作，而不是一次性煽情；结尾动作要能自然循环。',
  },
  {
    id: 'distance-call',
    title: '远距离问候 · 三幕结构',
    durationSec: 30,
    keywords: ['电话', '异地', '父母', '思念', '视频', '距离', '问候', '独居'],
    propAnchor: '一部亮起的手机屏幕（距离与联系的唯一通道）',
    quotes: [],
    beatSheet: [
      { time: '00:00-00:08', beat: '日常细节开场：两边各自吃饭、各自忙碌，手机放在桌角没有响。' },
      { time: '00:09-00:20', beat: '情绪转折：一方拿起手机又放下，最终只发了一句很短的问候。' },
      { time: '00:21-00:30', beat: '温暖留白：另一边看到消息，笑着回了一个字，镜头停在两盏同时亮着的屏幕上。' },
    ],
    writingRule: '不渲染孤独，重点拍“想联系又怕打扰”的那一秒犹豫，让观众自己补完情绪。',
  },
  {
    id: 'stranger-kindness',
    title: '陌生人的善意 · 三幕结构',
    durationSec: 30,
    keywords: ['陌生人', '帮助', '善意', '感谢', '城市', '互助', '雨天', '公交'],
    propAnchor: '一次没有留下姓名的伸手（扶一把、递张纸、让个座）',
    quotes: [],
    beatSheet: [
      { time: '00:00-00:08', beat: '日常细节开场：拥挤的雨天路口，主角拎着东西腾不出手。' },
      { time: '00:09-00:20', beat: '情绪转折：陌生人默默帮忙，没等道谢就走进人群。' },
      { time: '00:21-00:30', beat: '温暖留白：主角后来也帮了另一个人，镜头不拍脸，只拍那只伸出去的手。' },
    ],
    writingRule: '不神化好人，拍“普通人顺手做了一件小事”，让善意通过动作传递而不是台词解释。',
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
