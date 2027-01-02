import { describe,expect,it,vi } from 'vitest';
import { parseCraftCommand, validateCraftProposal } from '../CraftAssistant';
import { suggestCraft } from '../ai/craftProvider';
import { imageServiceId } from '../ai/openAiEndpoints';

const endpoint='https://example.test/compat/v1/images/generations';
const request={model:'example-text',instruction:'让这个区域的针迹有一点弧度',selection:'face' as const,serviceId:imageServiceId(endpoint)};
const credentials={openaiImage:{model:'image',endpoint,apiKey:'sample-key'}};
describe('craft instructions',()=>{
  it('parses explicit instructions and rejects partial matches, ambiguous references, and incompatible needles',()=>{
    expect(parseCraftCommand('选区改成榻榻米，针向 35 度，弯曲 -20 度','face')).toEqual({
      scope:'selected',patch:{technique:'tatami',angleDeg:35,flowBendDeg:-20}});
    expect(parseCraftCommand('全图 8 色，细节 80','none')).toEqual({scope:'image',patch:{maxColors:8,detail:80}});
    expect(parseCraftCommand('全图卷毛，毛束密度 95%，10 色','none')).toEqual({
      scope:'image',patch:{mode:'fur',furStyle:'curly',furDensity:95,maxColors:10}});
    for (const text of ['全图长毛，针向 15 度','结构照片，短毛','绒毛，毛束密度 130%','选区卷毛']) {
      expect(()=>parseCraftCommand(text,'face')).toThrow();
    }
    expect(parseCraftCommand('这里改为三重针，针距1.2毫米','line').patch).toEqual({technique:'bean',spacingMm:1.2});
    for (const text of ['鼻子改成红色','全图 18 色','不要去掉背景','全图 6 色再导出','8 色，针距 1','弯曲 40 度','缎面，弯曲10度']) {
      expect(()=>parseCraftCommand(text,'face')).toThrow();
    }
    expect(()=>parseCraftCommand('缎面','line')).toThrow();
    expect(()=>parseCraftCommand('选区改成红色','none')).toThrow();
    for(const patch of [{rings:[]},{color:'url(a)'},{flowBendDeg:NaN},{technique:'bean'},{spacingMm:0}]) {
      expect(()=>validateCraftProposal({scope:'selected',patch},'face')).toThrow();
    }
  });
  it('only transmits instruction, model and selection type and accepts a bounded parameter patch',async()=>{
    const response={scope:'selected',patch:{flowBendDeg:15}};
    const send=vi.fn(async(_input:RequestInfo|URL,_init?:RequestInit)=>Response.json({choices:[{message:{content:JSON.stringify(response)}}]}));
    await expect(suggestCraft({...request,source:'private-photo'} as typeof request,credentials,send)).resolves.toEqual(response);
    const [url,init]=send.mock.calls[0]!;
    expect(url).toBe('https://example.test/compat/v1/chat/completions');
    expect(init!.body).not.toContain('private-photo');
    expect(init!.body).not.toContain('sample-key');
    expect(init!.redirect).toBe('error');
    expect(JSON.parse(String(init!.body)).messages[1].content).toBe(request.instruction);
    await expect(suggestCraft({...request,serviceId:'different'},credentials,send)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not execute model instructions outside the allowed schema or echo raw errors',async()=>{
    for(const content of ['sample-key','{"scope":"image","patch":{"maxColors":0}}','{"scope":"selected","patch":{"export":true}}']) {
      const send=async()=>Response.json({choices:[{message:{content}}]});
      await expect(suggestCraft(request,credentials,send)).rejects.toThrow('模型未返回可用');
    }
  });
});
