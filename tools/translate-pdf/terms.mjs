/**
 * Canned translations for the parts of a paper where a general-purpose engine
 * reliably goes wrong: "Abstract" becomes 抽象的, "Attention" becomes 注意事项.
 * Section headings are matched whole, after their numbering is stripped.
 */

const SECTIONS_ZH = {
  abstract: '摘要',
  introduction: '引言',
  'related work': '相关工作',
  'related works': '相关工作',
  background: '背景',
  preliminaries: '预备知识',
  'problem formulation': '问题定义',
  method: '方法',
  methods: '方法',
  methodology: '方法',
  'our method': '本文方法',
  approach: '方法',
  'model architecture': '模型架构',
  architecture: '架构',
  attention: '注意力机制',
  'self-attention': '自注意力',
  experiments: '实验',
  'experimental setup': '实验设置',
  'experiment setup': '实验设置',
  setup: '实验设置',
  implementation: '实现细节',
  'implementation details': '实现细节',
  datasets: '数据集',
  dataset: '数据集',
  'evaluation metrics': '评价指标',
  metrics: '评价指标',
  baselines: '基线方法',
  results: '实验结果',
  'main results': '主要结果',
  'results and analysis': '结果与分析',
  analysis: '分析',
  'ablation study': '消融实验',
  'ablation studies': '消融实验',
  ablations: '消融实验',
  discussion: '讨论',
  limitations: '局限性',
  'future work': '未来工作',
  conclusion: '结论',
  conclusions: '结论',
  'conclusion and future work': '结论与展望',
  'broader impact': '更广泛的影响',
  'ethics statement': '伦理声明',
  'reproducibility statement': '可复现性声明',
  acknowledgments: '致谢',
  acknowledgements: '致谢',
  references: '参考文献',
  bibliography: '参考文献',
  appendix: '附录',
  appendices: '附录',
  'supplementary material': '补充材料',
  'training details': '训练细节',
  'model details': '模型细节',
  'why self-attention': '为何使用自注意力',
  'encoder and decoder stacks': '编码器与解码器堆栈',
  'position-wise feed-forward networks': '逐位置前馈网络',
  'positional encoding': '位置编码'
};

const TRADITIONAL = { 摘要: '摘要', 引言: '引言' }; // zh-TW falls back to the same wording

/** `3.1 Related Work` -> `相关工作`, or null when nothing is known. */
export function sectionTitle(text, lang = 'zh-CN') {
  if (!lang.startsWith('zh')) return null;
  const m = String(text).trim().match(/^((?:\d+|[A-Z])(?:\.\d+)*\.?\s+|^)([^]{1,60}?)[.:：]?\s*$/);
  if (!m) return null;
  const head = m[2].toLowerCase().replace(/\s+/g, ' ').trim();
  const hit = SECTIONS_ZH[head];
  if (!hit) return null;
  return (m[1] ? m[1].trim() + ' ' : '') + (TRADITIONAL[hit] || hit);
}

/** Terms handed to an LLM so it does not reinvent standard wording. */
export const DEFAULT_GLOSSARY = [
  ['attention', '注意力'],
  ['self-attention', '自注意力'],
  ['transformer', 'Transformer'],
  ['token', 'token'],
  ['embedding', '嵌入'],
  ['fine-tuning', '微调'],
  ['pre-training', '预训练'],
  ['benchmark', '基准'],
  ['baseline', '基线'],
  ['ablation', '消融'],
  ['state-of-the-art', '最先进'],
  ['inference', '推理'],
  ['throughput', '吞吐'],
  ['latency', '延迟']
];
