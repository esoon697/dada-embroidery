export const examples = [
  {
    key: 'peaks', name: '日照雪山', fabric: '#24465a', edge: '#92c7bd',
    prompt: '圆形风景图案，金色太阳从两座雪山后升起，前景两棵墨绿松树，深蓝底，五色平涂，轮廓清晰，无文字。',
    motif: (
      <>
        <circle cx="92" cy="48" r="20" fill="#ffb452" />
        <path d="M12 95 59 36 83 65 100 48 148 105V140H12Z" fill="#578f9c"/>
        <path d="M36 65 59 36 80 61 62 54 54 62 51 55ZM84 64 100 48 119 71 99 61 94 67Z" fill="#fff5da"/>
        <path d="M4 98Q39 81 71 94T154 85V151H4Z" fill="#93ccbd"/>
        <path d="M4 118Q77 109 155 94V152H4Z" fill="#144c47"/>
        {[40, 113, 127].map((x, i) => <path key={x} transform={`translate(${x} ${i === 0 ? 70 : i === 1 ? 62 : 80})`} d="M0 0 -10 19 -5 18 -15 32 -9 31 -20 47H20L9 31 15 32 5 18 10 19Z" fill="#144c47"/>)}
        <path d="M86 89Q52 94 77 103T63 133" fill="none" stroke="#fff5da" strokeWidth="4" strokeLinecap="round"/>
      </>
    ),
  },
  {
    key: 'flowers', name: '春日花束', fabric: '#f5e5c4', edge: '#edb76c',
    prompt: '奶油白底的圆形花卉图案，三朵珊瑚红与金黄色雏菊，墨绿色枝叶，花瓣简洁饱满，色块分明，无文字。',
    motif: (
      <>
        <path d="M77 126 80 42M84 127Q70 79 42 73M70 126Q81 94 117 67" stroke="#28594b" strokeWidth="4" fill="none"/>
        <path d="M70 107Q39 111 33 91Q56 88 70 107M84 108Q108 84 127 95Q118 114 84 108M75 82Q58 75 60 59Q76 64 75 82M86 83Q84 65 98 62Q101 76 86 83" fill="#377562"/>
        {[[46, 72, .8], [112, 62, .85], [77, 42, 1]].map(([x,y,s], i) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
            {Array.from({ length: 9 }, (_, j) => <ellipse key={j} cy="-14" rx="6" ry="11" transform={`rotate(${j * 40})`} fill={['#e78a35', '#de674b', '#c7493c'][i]}/>)}
            <circle r="9" fill="#ffbf43" stroke="#874130" strokeWidth="2"/>
            <circle r="5" stroke="#975029" strokeWidth="2" fill="none" strokeDasharray="1 3"/>
          </g>
        ))}
        <path d="M78 112Q47 94 56 113Q60 120 78 112Q107 94 102 111Q96 118 78 112L63 129M78 112L95 129" stroke="#c7493c" strokeWidth="4" strokeLinecap="round" fill="none"/>
      </>
    ),
  },
  {
    key: 'moon', name: '月夜小猫', fabric: '#373455', edge: '#aea4d6',
    prompt: '圆形夜景图案，蓝紫色夜空里一只深蓝小猫坐在金色月牙上，点缀三颗星星，清晰剪影，四色以内，无文字。',
    motif: (
      <>
        <path d="M76 25A52 52 0 1 0 133 94A49 49 0 0 1 76 25" fill="#ffcb64"/>
        <path d="M72 105Q68 85 81 75Q67 70 73 47L84 56Q91 54 98 56L109 45Q116 66 103 76Q115 89 109 106Q94 116 72 105Z" fill="#181e38"/>
        <path d="M94 103Q70 112 62 94T50 87" stroke="#181e38" fill="none" strokeWidth="7" strokeLinecap="round"/>
        <path d="M81 76Q92 81 102 76" stroke="#f59160" strokeWidth="4" fill="none"/>
        <path d="M91 21 93 29 101 31 93 33 91 41 89 33 81 31 89 29ZM123 67 125 73 131 75 125 77 123 83 121 77 115 75 121 73ZM60 58 62 64 68 66 62 68 60 74 58 68 52 66 58 64Z" fill="#fff2c7"/>
      </>
    ),
  },
];

export function BadgeArt({ item }: { item: typeof examples[number] }) {
  const { key, fabric, edge, motif } = item;
  return (
    <svg aria-hidden="true" viewBox="0 0 160 160">
      <defs>
        <clipPath id={`rim-${key}`}><circle cx="80" cy="80" r="65"/></clipPath>
        <pattern id={`thread-${key}`} width="3" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
          <path d="M0 0V4" stroke="#0d131e" strokeOpacity=".32" strokeWidth="1.5"/>
          <path d="M1 0V4" stroke="#fff" strokeOpacity=".18"/>
        </pattern>
      </defs>
      <circle cx="80" cy="80" r="71" fill={fabric} stroke={edge} strokeWidth="8"/>
      <circle cx="80" cy="80" r="71" fill="none" stroke="#19212d" strokeOpacity=".4" strokeWidth="7" strokeDasharray="1 2"/>
      <g clipPath={`url(#rim-${key})`}>{motif}</g>
      <circle cx="80" cy="80" r="65" fill={`url(#thread-${key})`} stroke={edge} strokeWidth="1.6" strokeDasharray="4 3"/>
    </svg>
  );
}

export function Badges({ onChoose }: { onChoose: (prompt: string) => void }) {
  return (
    <div className="prompt-badges">
      {examples.map(item => (
        <button type="button" key={item.key} title={`填入示例描述 · ${item.name}`} onClick={() => onChoose(item.prompt)} data-testid={`example-${item.key}`}>
          <i className={'sample-' + item.key} aria-hidden="true"/>
          <span>{item.name}</span>
        </button>
      ))}
    </div>
  );
}

export function withExample(draft: string, prompt: string) {
  const before = draft.trimEnd();
  if (!before || examples.some(item => item.prompt === before)) return prompt;
  return before.endsWith(prompt) ? draft : before + '\n' + prompt;
}

export function PromptExamples({ draft, onChange }: { draft: string; onChange: (value: string) => void }) {
  const choose = (prompt: string) => onChange(withExample(draft, prompt));
  return (
    <div className="prompt-examples">
      <h2>想绣一个什么图案？</h2>
      <p>点击布贴填入示例描述，或在右侧写下自己的想法。</p>
      <Badges onChoose={choose} />
      <small>用几种纯色和清晰的轮廓，分区后更容易调整针法。</small>
    </div>
  );
}
