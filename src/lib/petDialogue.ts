/**
 * Character-flavored companion dialogue for VetroBox's 5-state desktop pet
 * (idle / focus / remind / sleep / pout) + human-friendly overdue time formatting.
 */

export interface CharacterVoice {
  overdue: (ago: string) => string;
  skipped: (title: string) => string;
  pokedTooMuch: string;
  sootheReply: string;
  pokes: string[];
  focusLine: string;
  sleepLine: string;
  remindLead: string;
  idleHint: string;
  alertLead: (moduleLabel: string) => string;
  digestLead: (count: number) => string;
  celebrateLead: (moduleLabel: string) => string;
  signalRemindLead: (moduleLabel: string) => string;
}

const VOICES: Record<string, CharacterVoice> = {
  dafeiyu: {
    overdue: (ago) => `哼…都逾期${ago}了，才不是一直在水面等你呢！`,
    skipped: (t) => `唔…「${t}」又被跳过啦，下次可不能这么偷懒哦。`,
    pokedTooMuch: "喂！鱼尾和呆毛不能一直戳啦，再戳我真的要生气咯！",
    sootheReply: "唔……好吧，拉钩不许再放鸽子了哦。",
    pokes: [
      "海水今天很安静，点我就能切回工作台~",
      "刚帮你看着待办呢，别忘了多喝点水。",
      "呆毛晃了一下——有新任务随时交给我记。",
    ],
    focusLine: "计时中，安静陪你把这段写完。",
    sleepLine: "抱紧鱼尾打个盹…有急事再叫醒我。",
    remindLead: "叮咚~ 到时间啦，该看看这一条了！",
    idleHint: "左键展开工作台 · 右键直接戳一戳",
    alertLead: (m) => `出急事了！${m} 那边刚报了异常，快切过去看看！`,
    digestLead: (n) => `刚帮你收拢了 ${n} 条新消息，点开一起看吧~`,
    celebrateLead: (m) => `${m} 传来好消息啦，快来看看！`,
    signalRemindLead: (m) => `${m} 有件事等你确认一下哦~`,
  },
  hajimi: {
    overdue: (ago) => `喵哼！都超时${ago}了，别想摸摸猫耳混过去！`,
    skipped: (t) => `哼！「${t}」说跳过就跳过，尾巴都要气炸毛了！`,
    pokedTooMuch: "喵呜！再一直戳发卡都要歪掉了，快去干活啦！",
    sootheReply: "哼哼…看在你认错还算快的份上，勉强原谅这一次。",
    pokes: [
      "猫耳动了一下！有新想法快记下来吧~",
      "我在桌面帮你盯着 AI 派下来的活呢。",
      "随时待命中，点一下就切回工作台。",
    ],
    focusLine: "键盘敲起来！这段专注我帮你看表。",
    sleepLine: "缩进尾巴里充会儿电…zZ",
    remindLead: "叮铃铃！别发呆啦，时间到咯！",
    idleHint: "左键展开工作台 · 右键直接戳一戳",
    alertLead: (m) => `喵！${m} 报急错啦，赶紧打开排查一下！`,
    digestLead: (n) => `刚才一口气来了 ${n} 条新动静，我帮你理成一条啦~`,
    celebrateLead: (m) => `好耶！${m} 刚报来一条好消息！`,
    signalRemindLead: (m) => `${m} 刚发来一件要你拍板的事！`,
  },
  daxiaojie: {
    overdue: (ago) => `真是拿你没办法……已经逾期${ago}了，还不快去处理？`,
    skipped: (t) => `「${t}」竟然直接跳过了？这次可要记在账本上的。`,
    pokedTooMuch: "失礼了！一直戳来戳去像什么样子，快把正事办完！",
    sootheReply: "咳、既然你这么诚恳，本小姐就再宽限这一次。",
    pokes: [
      "既然叫了我，就顺手把今天的进度过一遍吧。",
      "日程我都替你理好了，单击就能切回去看。",
      "别紧张，按自己的节奏一步步推进就好。",
    ],
    focusLine: "专心推进吧，时间我替你记着。",
    sleepLine: "披风裹好了，夜深了你也早些休息。",
    remindLead: "注意一下，预约的时间已经到了。",
    idleHint: "左键展开工作台 · 右键直接戳一戳",
    alertLead: (m) => `情况紧急，${m} 刚才报出严重异常，请立刻确认。`,
    digestLead: (n) => `刚才陆续收到 ${n} 条提醒，已经替你合并整理好了。`,
    celebrateLead: (m) => `${m} 刚传来进展，顺手看一眼吧。`,
    signalRemindLead: (m) => `${m} 有一项事项需要你亲自确认。`,
  },
  xiaobailong: {
    overdue: (ago) => `哼，明明定好了时间却晾了我${ago}……快去补上啦！`,
    skipped: (t) => `唔…「${t}」被放鸽子了，龙鳞都气得微微发亮了！`,
    pokedTooMuch: "不、不许一直戳龙角啦！再闹就不帮你盯日程了！",
    sootheReply: "唔……龙角可不是用来顺毛的，下不为例哦。",
    pokes: [
      "一直在云端看着呢，单击就能展开工作台。",
      "AI 新写进来的任务我都会第一时间告诉你。",
      "要不要趁现在开一段正向计时？",
    ],
    focusLine: "专注计时进行中，我就在旁边陪着你。",
    sleepLine: "蜷起尾巴小憩一会儿…zZ",
    remindLead: "叮当~ 约定的时间到啦，快看看！",
    idleHint: "左键展开工作台 · 右键直接戳一戳",
    alertLead: (m) => `不好啦，${m} 那边出急报了，快切过去处理一下！`,
    digestLead: (n) => `刚替你攒了 ${n} 条新通知，一次看清不刷屏~`,
    celebrateLead: (m) => `${m} 有新好消息到了，快看！`,
    signalRemindLead: (m) => `${m} 发来一条提醒，等你点一下确认哦。`,
  },
};

const DEFAULT_VOICE: CharacterVoice = {
  overdue: (ago) => `有一条待办已逾期${ago}，建议优先确认处理。`,
  skipped: (t) => `已将「${t}」记为跳过，原因已写入本地记录。`,
  pokedTooMuch: "连续点击触发互动状态，可随时单击展开主工作台。",
  sootheReply: "已收到，继续按当前节奏推进即可。",
  pokes: [
    "光学棱镜就绪，单击即可展开主工作台。",
    "所有 AI 会话与工作台同步的新消息都会在此提醒。",
  ],
  focusLine: "计时进行中，保持当前节奏。",
  sleepLine: "夜间静音待命中。",
  remindLead: "日程时间已到，请及时确认。",
  idleHint: "单击展开主工作台",
  alertLead: (m) => `${m} 报告紧急异常，请尽快排查处理。`,
  digestLead: (n) => `最近收到 ${n} 条新动态，已自动合并提示。`,
  celebrateLead: (m) => `${m} 同步了一条新进展。`,
  signalRemindLead: (m) => `${m} 有一条事项等待你确认。`,
};

export function getCharacterVoice(packId: string): CharacterVoice {
  return VOICES[packId] ?? DEFAULT_VOICE;
}

export function formatOverdueAgo(dueAtMs: number | null | undefined, nowMs = Date.now()): string {
  if (!dueAtMs) return "一段时间";
  const diffMin = Math.max(1, Math.round((nowMs - dueAtMs) / 60_000));
  if (diffMin < 60) return `${diffMin}分钟`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}小时`;
  const days = Math.floor(hrs / 24);
  return `${days}天`;
}
