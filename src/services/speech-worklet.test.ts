import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect,it } from 'vitest'
const source=readFileSync(`${process.cwd()}/src/services/speech-worklet.js`,'utf8')
for(const rate of [44100,48000])it(`resamples ${rate} Hz to signed mono 16 kHz PCM and flushes the tail`,()=>{
 let Processor:any;const frames:any[]=[];
 class Base {port={postMessage:(data:any)=>frames.push(data),onmessage:null as any}}
 runInNewContext(source,{sampleRate:rate,AudioWorkletProcessor:Base,registerProcessor:(_name:string,p:any)=>{Processor=p},ArrayBuffer,DataView,Math});
 const p=new Processor();const input=new Float32Array(rate/10+rate/100).fill(-.5);
 for(let i=0;i<input.length;i+=128)p.process([[input.subarray(i,i+128)]],[[new Float32Array(128)]]);
 p.port.onmessage({data:'flush'});
 const buffers=frames.filter(f=>f instanceof ArrayBuffer);expect(buffers.reduce((n,b)=>n+b.byteLength,0)).toBe(1760*2);
 expect(new DataView(buffers[0]).getInt16(0,true)).toBe(-16384);expect(frames.at(-1)).toBe('flushed');
})
