import os,pathlib,subprocess,time,json,urllib.request,urllib.error,sys,tempfile
b=pathlib.Path(tempfile.mkdtemp(prefix='mira-frozen-speech-'))
home=b/'smoke-engine-home';home.mkdir(exist_ok=True)
config={'agents':{'defaults':{'workspace':str(home/'workspace'),'model':'custom/smoke'}},'providers':{'custom':{'apiKey':'local-smoke-placeholder','apiBase':'http://127.0.0.1:9/v1'}},'gateway':{'host':'127.0.0.1','port':18792,'heartbeat':{'enabled':False}},'channels':{'ui':{'enabled':True}},'mesh':{'enabled':False,'accountAutoJoin':False},'tools':{'mcpServers':{}},'vault':{'enabled':False}}
(home/'config.json').write_text(json.dumps(config),encoding='utf-8')
exe=pathlib.Path(sys.argv[1]).resolve()
env=dict(os.environ,MIRA_HOME=str(home),PYTHONIOENCODING='utf-8',NO_COLOR='1')
result={}
help_run=subprocess.run([str(exe),'--help'],env=env,capture_output=True,timeout=90)
assert help_run.returncode==0, help_run.stderr.decode(errors='replace')[-1500:]
result['help']=True
with open(b/'frozen-engine-smoke.log','wb') as log:
 p=subprocess.Popen([str(exe),'run-gateway','--host','127.0.0.1','--port','18792'],env=env,stdout=log,stderr=log)
 try:
  deadline=time.monotonic()+100
  while time.monotonic()<deadline:
   if p.poll() is not None:raise RuntimeError(f'Frozen Engine exited {p.returncode}; see smoke log')
   try:
    with urllib.request.urlopen('http://127.0.0.1:18792/api/health',timeout=2) as r:health=json.load(r)
    if health.get('running'):break
   except (OSError,ValueError):pass
   time.sleep(1)
  else:raise TimeoutError('Engine startup health timeout')
  result['health']=health
  token=(home/'runtime/gateway-token').read_text().strip()
  req=urllib.request.Request('http://127.0.0.1:18792/api/account/speech/capabilities?session_id=smoke-test&scope=chat',headers={'Authorization':'Bearer '+token})
  with urllib.request.urlopen(req,timeout=15) as r: caps=json.load(r); result['speechRouteStatus']=r.status
  result['speechEligibility']=caps.get('reason',caps.get('code','available route'))
  result['noAudioOrPaidCalls']=True
 finally:
  p.terminate()
  try:p.wait(15)
  except subprocess.TimeoutExpired:p.kill();p.wait()
pathlib.Path('release-bundle/engine-smoke-result.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result))
