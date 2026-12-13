import {expect,test} from '@playwright/test';
import {openIsolatedPage} from './isolated';

test('asynchronous compilation and first-use fallback report shader link failures',async({page})=>{
  await openIsolatedPage(page);
  const errors=await page.evaluate(async()=>{
    const module='/node_modules/three/build/three.module.js',compiler='/src/render/compile.ts';
    const THREE=await import(module),{compileScene,prepareCompilation}=await import(compiler),errors=[];
    for(const precompile of [true,false]) {
      const renderer=new THREE.WebGLRenderer(),plane=new THREE.PlaneGeometry(2,2);
      const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,
        vertexShader:'void main(){gl_Position=vec4(position,1);}',fragmentShader:'void main(){this_is_not_glsl;}'});
      const scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
      const available=renderer.extensions.has.bind(renderer.extensions);
      renderer.extensions.has=(name:string)=>name==='KHR_parallel_shader_compile'?false:available(name);
      prepareCompilation(renderer);
      try {
        if(precompile)await compileScene(renderer,scene,new THREE.Camera(),null);
        else renderer.render(scene,new THREE.Camera());
        errors.push('');
      } catch(error) {errors.push(String(error));}
      finally {material.dispose();plane.dispose();renderer.dispose();renderer.forceContextLoss();}
    }
    return errors;
  });
  expect(errors).toHaveLength(2);
  for(const error of errors)expect(error).toMatch(/shader linking failed/i);
});

test('camera updates draw previews while tracer compilation and particle tables are pending',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const module='/src/settings.ts',{defaults}=await import(module);
    const source=`
      let holdShaders=true,holdGuides=true,holdParticles=true,tracerReady=false,previewDraws=0,tracerDraws=0,currentProgram=null,nativeParallel=false;
      const tracerShaders=new Set(),guideShaders=new Set(),previewShaders=new Set(),tracerPrograms=new Set(),guidePrograms=new Set(),previewPrograms=new Set(),jobs=[];
      const prototype=WebGL2RenderingContext.prototype;
      const extension=prototype.getExtension,parameter=prototype.getProgramParameter,shaderSource=prototype.shaderSource,attach=prototype.attachShader,use=prototype.useProgram;
      prototype.getExtension=function(name){
        const found=extension.call(this,name);
        if(name!=='KHR_parallel_shader_compile')return found;
        nativeParallel=!!found;
        // SwiftShader lacks KHR. Model the driver's completion flag while
        // retaining actual shader compilation and real preview/path draws.
        return found??{COMPLETION_STATUS_KHR:0x91B1};
      };
      prototype.getProgramParameter=function(program,name){
        if(name===0x91B1){
          if(holdShaders&&tracerPrograms.has(program))return false;
          if(holdGuides&&guidePrograms.has(program))return false;
          const ready=parameter.call(this,program,nativeParallel?name:this.LINK_STATUS);
          if(tracerPrograms.has(program)&&ready)tracerReady=true;
          return ready;
        }
        return parameter.call(this,program,name);
      };
      prototype.shaderSource=function(shader,source){
        if(source.includes('void advancePath('))tracerShaders.add(shader);
        if(source.includes('float cloudDepth('))guideShaders.add(shader);
        if(source.includes('uSurfaceKind'))previewShaders.add(shader);
        return shaderSource.call(this,shader,source);
      };
      prototype.attachShader=function(program,shader){
        if(tracerShaders.has(shader))tracerPrograms.add(program);
        if(guideShaders.has(shader))guidePrograms.add(program);
        if(previewShaders.has(shader))previewPrograms.add(program);
        return attach.call(this,program,shader);
      };
      prototype.useProgram=function(program){currentProgram=program;return use.call(this,program);};
      for(const name of ['drawArrays','drawElements']){
        const draw=prototype[name];
        prototype[name]=function(...args){
          if(tracerPrograms.has(currentProgram)){
            if(holdShaders||holdParticles)throw new Error('Physical draw before its dependencies were ready');
            tracerDraws++;
          }
          if(holdGuides&&guidePrograms.has(currentProgram))throw new Error('Guides drawn before compilation completed');
          if(previewPrograms.has(currentProgram))previewDraws++;
          return draw.apply(this,args);
        };
      }
      const send=globalThis.postMessage.bind(globalThis),particlePost=Worker.prototype.postMessage;
      Worker.prototype.postMessage=function(...args){
        if(holdParticles&&args[0]?.population!==undefined&&args[0]?.start!==undefined){jobs.push([this,args]);return;}
        return particlePost.apply(this,args);
      };
      globalThis.postMessage=(message,...args)=>send(message.type==='stats'?{...message,probe:{previewDraws,tracerDraws,tracerReady,queued:jobs.length,populations:[...new Set(jobs.map(([,args])=>args[0].population))]}}:message,...args);
      globalThis.addEventListener('message',event=>{
        if(event.data.type==='test-release-shaders'){holdShaders=false;event.stopImmediatePropagation();}
        if(event.data.type==='test-release-guides'){holdGuides=false;event.stopImmediatePropagation();}
        if(event.data.type==='test-release-particles'){
          holdParticles=false;for(const [worker,args] of jobs)particlePost.apply(worker,args);jobs.length=0;event.stopImmediatePropagation();
        }
      });
      await import(${JSON.stringify(new URL('/src/render/worker.ts',location.href).href)});
      send({type:'test-ready'});
    `;
    type Message={type:string;message?:string;stats?:{samples:number;mode:string;preparing:string|null;accumulation:number};probe?:{previewDraws:number;tracerDraws:number;tracerReady:boolean;queued:number;populations:number[]}};
    const url=URL.createObjectURL(new Blob([source],{type:'application/javascript'})),worker=new Worker(url,{type:'module'});
    const history:Message[]=[],waiters:{accept:(message:Message)=>boolean;resolve:(message:Message)=>void;reject:(error:Error)=>void}[]=[];
    let failure:Error|undefined,acks=0;
    const fail=(message:string)=>{failure=new Error(message);for(const waiter of waiters)waiter.reject(failure);waiters.length=0;};
    worker.onerror=event=>fail(event.message);
    worker.onmessage=({data}:MessageEvent<Message>)=>{
      if(data.type==='error'){fail(data.message!);return;}
      if(data.type==='ack')acks++;
      history.push(data);
      for(let i=waiters.length-1;i>=0;i--)if(waiters[i].accept(data)){waiters[i].resolve(data);waiters.splice(i,1);}
    };
    const next=(accept:(message:Message)=>boolean)=>{
      if(failure)return Promise.reject(failure);
      const found=history.find(accept);
      return found?Promise.resolve(found):new Promise<Message>((resolve,reject)=>waiters.push({accept,resolve,reject}));
    };
    try {
      await next(message=>message.type==='test-ready');
      const state={settings:{...defaults,quality:'fast',clouds:false,paused:true},width:96,height:64,pixelRatio:1,
        position:[0.2,-3.8,-8.4],quaternion:[0,0,0,1],interacting:false,resetWeather:false};
      const canvas=new OffscreenCanvas(96,64);worker.postMessage({type:'init',canvas,state},[canvas]);
      const initial=await next(message=>message.stats?.preparing==='shaders'&&message.probe!.previewDraws>0&&message.probe!.queued>0);
      state.position[0]+=0.02;state.interacting=true;worker.postMessage({type:'state',state});
      await next(message=>message.type==='ack'&&acks>=2);
      const moved=await next(message=>message.stats!==undefined&&message.stats.accumulation>initial.stats!.accumulation&&message.probe!.previewDraws>initial.probe!.previewDraws);
      worker.postMessage({type:'test-release-shaders'});
      const guides=await next(message=>message.stats?.preparing==='shaders'&&message.probe!.tracerReady&&message.probe!.previewDraws>moved.probe!.previewDraws);
      worker.postMessage({type:'test-release-guides'});
      const atmosphere=await next(message=>message.stats?.preparing==='atmosphere'&&message.probe!.previewDraws>guides.probe!.previewDraws);
      worker.postMessage({type:'test-release-particles'});state.interacting=false;worker.postMessage({type:'state',state});
      const finished=await next(message=>message.stats?.mode==='path'&&message.stats.samples>0&&message.stats.preparing===null);
      // Clear air never asked for droplets; enabling clouds prepares them first.
      const enabled=performance.now();
      state.settings={...state.settings,clouds:true};worker.postMessage({type:'state',state});
      const waiting=await next(message=>message.stats?.preparing==='atmosphere'&&message.stats.accumulation>finished.stats!.accumulation);
      const cloudy=await next(message=>message.stats?.mode==='path'&&message.stats.samples>0&&message.stats.preparing===null&&message.stats.accumulation>finished.stats!.accumulation);
      return {initial,moved,guides,atmosphere,finished,waiting,cloudy,cloudDelay:performance.now()-enabled,acks};
    } finally {worker.terminate();URL.revokeObjectURL(url);}
  });
  for(const stage of [result.initial,result.moved,result.guides,result.atmosphere]) {
    expect(stage.stats!.mode).toBe('preview');
    expect(stage.stats!.samples).toBe(0);
    expect(stage.probe!.tracerDraws).toBe(0);
  }
  expect(result.moved.probe!.previewDraws).toBeGreaterThan(result.initial.probe!.previewDraws);
  expect(result.finished.probe!.tracerDraws).toBeGreaterThan(0);
  expect(result.atmosphere.probe!.populations).toEqual([0]);
  expect(result.waiting.stats!.samples).toBe(0);
  expect(result.cloudy.probe!.tracerDraws).toBeGreaterThan(result.finished.probe!.tracerDraws);
  await test.info().attach('cloud-delay',{body:String(result.cloudDelay),contentType:'text/plain'});
  expect(result.acks).toBeGreaterThanOrEqual(3);
});

test('Save image waits for a drawn preview, not for a nonempty ray size or bright pixels',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const module='/src/settings.ts',{defaults}=await import(module);
    const source=`
      let holdPreview=true,holdTracer=true,previewQueries=0,previewDraws=0,currentProgram=null,nativeParallel=false;
      const previewShaders=new Set(),previewPrograms=new Set(),tracerShaders=new Set(),tracerPrograms=new Set();
      const prototype=WebGL2RenderingContext.prototype;
      const extension=prototype.getExtension,parameter=prototype.getProgramParameter,shaderSource=prototype.shaderSource,attach=prototype.attachShader,use=prototype.useProgram;
      prototype.getExtension=function(name){
        const found=extension.call(this,name);
        if(name!=='KHR_parallel_shader_compile')return found;
        nativeParallel=!!found;return found??{COMPLETION_STATUS_KHR:0x91B1};
      };
      prototype.getProgramParameter=function(program,name){
        if(name===0x91B1){
          if(previewPrograms.has(program)){previewQueries++;if(holdPreview)return false;}
          if(holdTracer&&tracerPrograms.has(program))return false;
          return parameter.call(this,program,nativeParallel?name:this.LINK_STATUS);
        }
        return parameter.call(this,program,name);
      };
      prototype.shaderSource=function(shader,source){
        if(source.includes('uSurfaceKind'))previewShaders.add(shader);
        if(source.includes('void advancePath('))tracerShaders.add(shader);
        return shaderSource.call(this,shader,source);
      };
      prototype.attachShader=function(program,shader){
        if(previewShaders.has(shader))previewPrograms.add(program);
        if(tracerShaders.has(shader))tracerPrograms.add(program);
        return attach.call(this,program,shader);
      };
      prototype.useProgram=function(program){currentProgram=program;return use.call(this,program);};
      for(const name of ['drawArrays','drawElements']){
        const draw=prototype[name];
        prototype[name]=function(...args){if(previewPrograms.has(currentProgram))previewDraws++;return draw.apply(this,args);};
      }
      const send=globalThis.postMessage.bind(globalThis);
      globalThis.postMessage=(message,...args)=>send(message.type==='stats'?{...message,probe:{previewQueries,previewDraws}}:message,...args);
      globalThis.addEventListener('message',event=>{
        if(event.data.type==='test-release-preview'){holdPreview=false;event.stopImmediatePropagation();}
        if(event.data.type==='test-release-tracer'){holdTracer=false;event.stopImmediatePropagation();}
      });
      await import(${JSON.stringify(new URL('/src/render/worker.ts',location.href).href)});
      send({type:'test-ready'});
    `;
    type Stats={samples:number;mode:string;preparing:string|null;raySize:string;presentable:boolean};
    type Message={type:string;message?:string;id?:number;blob?:Blob|null;stats?:Stats;probe?:{previewQueries:number;previewDraws:number}};
    const url=URL.createObjectURL(new Blob([source],{type:'application/javascript'})),worker=new Worker(url,{type:'module'});
    const history:Message[]=[],waiters:{accept:(message:Message)=>boolean;resolve:(message:Message)=>void;reject:(error:Error)=>void}[]=[];
    let failure:Error|undefined,nextId=0;
    worker.onerror=event=>{failure=new Error(event.message);for(const waiter of waiters)waiter.reject(failure);};
    worker.onmessage=({data}:MessageEvent<Message>)=>{
      if(data.type==='error'){failure=new Error(data.message);for(const waiter of waiters)waiter.reject(failure);return;}
      history.push(data);
      for(let i=waiters.length-1;i>=0;i--)if(waiters[i].accept(data)){waiters[i].resolve(data);waiters.splice(i,1);}
    };
    const next=(accept:(message:Message)=>boolean)=>failure?Promise.reject(failure):history.find(accept)
      ? Promise.resolve(history.find(accept)!) : new Promise<Message>((resolve,reject)=>waiters.push({accept,resolve,reject}));
    const save=async()=>{
      const id=nextId++;worker.postMessage({type:'screenshot',id});
      const {blob}=await next(message=>message.type==='screenshot'&&message.id===id);
      if(!blob)return null;
      const image=await createImageBitmap(blob),context=new OffscreenCanvas(image.width,image.height).getContext('2d')!;
      context.drawImage(image,0,0);const rgba=context.getImageData(0,0,image.width,image.height).data;
      let max=0;for(let i=0;i<rgba.length;i+=4)max=Math.max(max,rgba[i],rgba[i+1],rgba[i+2]);
      return {width:image.width,height:image.height,max};
    };
    try {
      await next(message=>message.type==='test-ready');
      const state={settings:{...defaults,quality:'fast',clouds:false,paused:true},width:96,height:64,pixelRatio:1,
        position:[0.2,-3.8,-8.4],quaternion:[0,0,0,1],interacting:false,resetWeather:false};
      const canvas=new OffscreenCanvas(96,64);worker.postMessage({type:'init',canvas,state},[canvas]);
      // The ray size is known and the renderer is polling the held preview program.
      const held=await next(message=>!!message.stats?.raySize&&message.probe!.previewQueries>1);
      const early=await save();
      worker.postMessage({type:'test-release-preview'});
      const drawn=await next(message=>message.stats?.presentable===true);
      const preview=await save();
      // A legitimately black view: no sunlight, minimum fixed exposure.
      Object.assign(state.settings,{solarPower:0,adaptiveExposure:false,exposure:0.0625});worker.postMessage({type:'state',state});
      worker.postMessage({type:'test-release-tracer'});
      const traced=await next(message=>message.stats?.mode==='path'&&message.stats.samples>0);
      const dark=await save();
      return {held,early,drawn,preview,traced,dark};
    } finally {worker.terminate();URL.revokeObjectURL(url);}
  });
  expect(result.held.stats!.presentable).toBe(false);
  expect(result.held.probe!.previewDraws).toBe(0);
  expect(result.early).toBeNull();
  expect(result.drawn.stats!.mode).toBe('preview');
  expect(result.drawn.stats!.samples).toBe(0);
  expect(result.drawn.probe!.previewDraws).toBeGreaterThan(0);
  expect(result.preview).toMatchObject({width:96,height:64});
  expect(result.preview!.max).toBeGreaterThan(0);
  expect(result.traced.stats!.presentable).toBe(true);
  expect(result.dark).toMatchObject({width:96,height:64});
  expect(result.dark!.max).toBeLessThan(result.preview!.max);
});

test('resizing clears the drawn image until the next draw',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule);
    const habitat=new HabitatRenderer(document.createElement('canvas'),{...defaults,quality:'fast',clouds:false,paused:true});
    habitat.resize(64,48,'fast',1);
    const before=habitat.presentable;
    const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    while(!habitat.presentable){habitat.render(true);await tick();}
    habitat.resize(64,48,'fast',1);const sameSize=habitat.presentable;
    while(!habitat.presentable){habitat.render(true);await tick();}
    habitat.resize(80,40,'fast',1);const resized=habitat.presentable;
    while(!habitat.presentable){habitat.render(true);await tick();}
    habitat.dispose();
    return {before,sameSize,resized};
  });
  expect(result).toEqual({before:false,sameSize:false,resized:false});
});
