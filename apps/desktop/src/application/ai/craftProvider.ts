import { validateCraftProposal, type CraftRequest } from '../CraftAssistant';
import { imageServiceId, openAiEndpoint } from './openAiEndpoints';
import type { AiProviderCredentials } from './providerFactory';

const instruction = [
  '你是刺绣制版参数翻译器。只输出一个 JSON 对象，必须包含 scope 和 patch，禁止其他字段或 Markdown。',
  '全图 scope=image，patch 可含 maxColors 整数 2..16、detail 0..100、scalePercent 10..100、angleDeg 0..179、removeBackground 布尔、mode 为 auto/portrait/tone/flat/fur。',
  '动物毛发用 mode=fur，可含 furStyle 短毛 short、长毛 long、卷毛 curly 或绒毛 plush，furDensity 为整数 75..115。此模式不能指定 angleDeg。',
  '仅当前已选对象 scope=selected，patch 可含 color 为 #RRGGBB。面 face 可设 technique 为 tatami 或 satin，angleDeg 0..179，spacingMm 0.25..1.2，只有 tatami 可设 flowBendDeg -35..35。',
  '线 line 可设 technique 为 running 或 bean，spacingMm 0.8..6。无选区 none 禁止局部操作。',
  '不要补全无关参数。多目标、需要识别图像内容、无法确定或无法执行时返回 {}。',
].join(' ');

export async function suggestCraft(request:CraftRequest, credentials:AiProviderCredentials, send:typeof fetch=fetch) {
  const config=credentials.openaiImage;
  if (!config || request.serviceId!==imageServiceId(config.endpoint)) throw new Error('服务已更改，请重新选择。');
  if (typeof request.model!=='string' || !/^[\w.:\/-]{1,128}$/.test(request.model) ||
    typeof request.instruction!=='string' || request.instruction.length>300 || !request.instruction.trim() ||
    !['line','face','none'].includes(request.selection)) throw new Error('请填写文本模型名称与制版指令。');
  const url=openAiEndpoint(config.endpoint,'chat/completions');
  const service=new URL(url);
  if (service.protocol!=='https:' && !['127.0.0.1','localhost'].includes(service.hostname)) throw new Error('请使用 HTTPS 或本机服务。');
  const headers:Record<string,string>={'content-type':'application/json'};
  if (config.apiKey) headers.authorization='Bearer '+config.apiKey;
  // Never send the project, pixels, filenames, account metadata or geometry.
  const response=await send(url,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(20000),
    body:JSON.stringify({model:request.model,messages:[{role:'system',content:instruction+' 当前选区类型 '+request.selection},
      {role:'user',content:request.instruction}]})}).catch(()=>{throw new Error('无法连接文本模型，请检查服务配置。');});
  if (!response.ok) throw new Error('文本服务请求失败（HTTP '+response.status+'），请核对模型与权限。');
  try {
    const reader=response.body?.getReader();
    if (!reader) throw new Error();
    const decoder=new TextDecoder();
    let size=0, text='';
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>65536) { void reader.cancel(); throw new Error(); }
      text+=decoder.decode(value,{stream:true});
    }
    const content=JSON.parse(text+decoder.decode()).choices[0].message.content;
    return validateCraftProposal(JSON.parse(content),request.selection);
  } catch { throw new Error('模型未返回可用的制版参数，请明确范围与数值后再试。'); }
}
