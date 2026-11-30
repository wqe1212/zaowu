'use strict';
/**
 * 公益影像档案馆 · 内置经典公益广告母题样本库（M2 离线与对标参考真源）。
 * 资料整理自档案馆 .pipeline/film-notes/ 中的实证分镜与字幕台词，绝不虚构片名或台词。
 */

const MOTIFS = [
  {
    id: 'mama-xi-jiao',
    title: '妈妈，洗脚（1999）',
    durationSec: 46,
    keywords: ['洗脚', '妈妈', '父母', '孝亲', '感恩', '家风', '言传身教', '传承'],
    propAnchor: '一盆温热的洗脚水（行动代替说教）',
    quotes: [
      '你自己看啊，妈妈待会儿再给你讲。',
      '歇一会儿吧，不累，妈，烫烫脚啊，对您的睡眠有好处。',
      '妈妈，洗脚。',
      '将爱心传递下去。',
    ],
    beatSheet: [
      { time: '00:01–00:12', beat: '建立平凡夜晚日常：妈妈先哄孩子自己看画书，准备端水去服侍长辈。' },
      { time: '00:13–00:25', beat: '无声榜样观察：妈妈蹲下为奶奶洗脚轻声叮嘱，门边的幼童安静把一切看在眼里。' },
      { time: '00:26–00:38', beat: '情感反转动作：幼童自己摇摇晃晃端来一盆水走到妈妈面前，认真说出“妈妈，洗脚”。' },
      { time: '00:39–00:46', beat: '克制升华收尾：妈妈微怔后欣慰微笑，字幕“将爱心传递下去”点明以身作则。' },
    ],
    writingRule: '全片不讲一句道德大道理，用“观察—模仿—传递”的三段动作完成情感闭环。',
  },
  {
    id: 'kuaizi-pian',
    title: '筷子篇（2014）',
    durationSec: 301,
    keywords: ['筷子', '餐桌', '吃饭', '团圆', '回家', '长辈', '习惯', '中国'],
    propAnchor: '一双普通的木筷子（日常餐具承载代际记忆）',
    quotes: [
      '那是中国人，中国人要用筷子。',
      '年年有余。长命百岁。',
      '一双筷子，承载着中国人的情感和记忆。',
    ],
    beatSheet: [
      { time: '00:01–00:55', beat: '启蒙起兴：长辈手把手教孩童拿筷子，交代最朴素的家庭规矩与文化认同。' },
      { time: '00:56–02:55', beat: '多景别并置：多张餐桌交替展开夹菜、添饭、隔代照拂，密集堆叠烟火气细节。' },
      { time: '02:56–03:35', beat: '团圆高潮：除夕夜饭桌上晚辈给奶奶夹菜祝福，小物象接住大时代团圆情绪。' },
      { time: '03:36–05:01', beat: '主题点睛：由“筷子怎么用”收束至“一双筷子承载着情感与记忆”。' },
    ],
    writingRule: '通过同一个日常器物串联不同年代与多组家庭切片，用高频琐碎真细节取代宏大抒情。',
  },
  {
    id: 'bili-zjblood-thank-you',
    title: '我不认识你，但我谢谢你',
    durationSec: 60,
    keywords: ['献血', '陌生人', '互助', '感谢', '生命', '医院', '救援', '善良'],
    propAnchor: '一袋无声流动的生命热血与陌生人背影',
    quotes: [
      '我不认识你，但我谢谢你。',
    ],
    beatSheet: [
      { time: '00:00–00:18', beat: '紧急或脆弱处境引入：展现受助者在生命需要帮扶时的无助与等待。' },
      { time: '00:19–00:42', beat: '素昧平生的善意托举：展现普通志愿者卷起袖子、无私给予而不留姓名的瞬间。' },
      { time: '00:43–00:60', beat: '克制致谢收束：不刻意追问姓名，留下一句极轻却极具重量的“我不认识你，但我谢谢你”。' },
    ],
    writingRule: '不神化好人，拍出“平凡普通人默默做了一件实实在在的小事”带来的长尾敬意。',
  },
  {
    id: 'bili-bjpsa-left-behind-children',
    title: '关爱留守儿童（2020）',
    durationSec: 61,
    keywords: ['留守', '儿童', '老人', '电话', '思念', '乡村', '陪伴', '反诈', '回家'],
    propAnchor: '一盏乡村夜灯与反复张望村口的眼神',
    quotes: [
      '虫儿飞，虫儿飞，你在思念谁。',
      '父母无法分享他们每一次的成长。',
      '请关爱留守儿童。',
    ],
    beatSheet: [
      { time: '00:00–00:30', beat: '童谣反衬孤单：用轻柔童声旋律托住乡村孩童/老人独自生活、自己照顾自己的日常细节。' },
      { time: '00:31–00:48', beat: '缺席的对比：本该有父母或子女在旁的瞬间，镜头只拍空座椅或旧电话。' },
      { time: '00:49–01:01', beat: '呼告落版：温和提出陪伴与联系的现实行动建议。' },
    ],
    writingRule: '避免居高临下地展示苦难，而是聚焦“日常本该有人在场却空了一席”的细节留白。',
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
