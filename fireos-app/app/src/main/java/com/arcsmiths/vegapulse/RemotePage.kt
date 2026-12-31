package com.arcsmiths.vegapulse

internal fun remotePage(appstore: Boolean): Response {
    val nonce = secret()
    val extra = if (appstore) "" else EXTRA_PROVIDER_OPTIONS
    val policy = "default-src 'none'; script-src 'nonce-$nonce'; style-src 'nonce-$nonce'; connect-src 'self'; " +
        "frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    val html = """
        <!doctype html><html lang="en"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>VegaPulse remote</title>
        <style nonce="$nonce">
        *{box-sizing:border-box}body{margin:auto;max-width:470px;padding:22px;color:#eff9f7;background:#0c1217;font:16px system-ui}
        h1{font-size:22px;margin:8px 0 34px}h1 span{font-weight:400;color:#9fbaaf}
        h2{margin:0 0 8px;overflow-wrap:anywhere}p,label{color:#b6cbc5}p{overflow-wrap:anywhere}
        button,input,select{min-width:0;width:100%;font:inherit;border:0;border-radius:12px;background:#1b2a31;color:inherit;padding:14px;margin:6px 0 14px;accent-color:#4af59d}
        button{font-weight:650;cursor:pointer}button:active{opacity:.7}.primary{background:#4af59d;color:#0b2116}
        #pin{text-align:center;font-size:26px;letter-spacing:.35em}
        .row{display:flex;gap:8px}.row>*{flex:1}details{border-top:1px solid #2b4045;padding:18px 0}summary{cursor:pointer;margin-bottom:12px}
        #notice{color:#80efb7;min-height:22px}
        </style>
        <h1>VegaPulse <span>/ Phone remote</span></h1>
        <form id="pair"><h2>Connect to your TV</h2><p>Enter the six digits on the Phone Remote screen. Only pair on a trusted network.</p>
        <input id="pin" aria-label="TV PIN" inputmode="numeric" autocomplete="off" pattern="[0-9]{6}" maxlength="6" required>
        <button class="primary">Connect</button></form>
        <p role="status" id="notice"></p>
        <main hidden id="controls"><h2 id="title"></h2><p id="artist"></p>
        <div class="row"><button id="prev">Previous</button><button id="play" class="primary">Play</button><button id="next">Next</button></div>
        <label>Position<input id="seek" type="range" min="0" step="1000"></label>
        <label>Volume<input id="volume" type="range" min="0" max="1" step=".01"></label>
        <label>Source<select id="provider"><option value="radio">Radio</option><option value="podcasts">Podcasts</option>
        <option value="jellyfin">Jellyfin</option><option value="subsonic">Subsonic</option><option value="plex">Plex</option>
        <option value="audiobookshelf">Audiobookshelf</option>$extra</select></label>
        <details><summary>Sound, display and sleep</summary>
        <label>Equalizer<select id="preset"><option>flat</option><option>tv</option><option>bass</option><option>vocal</option><option>night</option></select></label>
        <label>Theme<select id="theme"><option>classic</option><option>kinetic</option><option>vinyl</option><option>hifi</option></select></label>
        <label>Sleep timer<select id="mode"><option value="off">Off</option><option value="15">15 min</option><option value="30">30 min</option>
        <option value="45">45 min</option><option value="60">60 min</option><option value="end_of_track">End of track</option></select></label></details>
        <details><summary>Quick setup</summary><form id="setup"><label>Destination<select id="target"></select></label>
        <label>Address only, without credentials<input id="url" type="url" required placeholder="https://"></label><button>Send to TV</button></form></details></main>
        <script nonce="$nonce">
        const el=id=>document.getElementById(id), notice=s=>el('notice').textContent=s;
        let token='',timer;
        async function api(path,data){
          const headers={'Content-Type':'application/json'};
          if(token)headers.Authorization='Bearer '+token;
          const r=await fetch('/api/companion/'+path,{method:data?'POST':'GET',headers,credentials:'omit',body:JSON.stringify(data)});
          if(r.status===401){token='';clearTimeout(timer);el('controls').hidden=true;el('pair').hidden=false}
          if(!r.ok)throw Error(r.status===429?'Restart Phone Remote on the TV to get a new PIN.':r.status===401?'Check the PIN or pair again.':'Request rejected. Check the address or settings.');
          return r.json()
        }
        async function poll(){
          try{
            const s=await api('state');
            el('title').textContent=s.title||s.trackTitle||'Ready to play';
            el('artist').textContent=s.artist||s.trackArtist||'';
            el('play').textContent=s.playing||s.isPlaying?'Pause':'Play';
            el('seek').disabled=!s.durationMs||s.isLive;el('seek').max=s.durationMs||1;
            for(const [id,v] of Object.entries({seek:s.positionMs??s.progressMs,volume:s.volume,provider:s.provider||s.activeProvider,theme:s.ambientTheme,preset:s.eqPreset,mode:s.sleepTimerMode||s.sleepTimer})){
              if(v!=null&&!el(id).matches(':active'))el(id).value=v
            }
          }catch(e){notice(e.message)}
          if(token)timer=setTimeout(poll,2000)
        }
        el('pair').onsubmit=async e=>{
          e.preventDefault();
          try{token=(await api('auth',{pin:el('pin').value})).token;el('pin').value='';notice('');
            el('pair').hidden=true;el('controls').hidden=false;poll()
          }catch(err){notice(err.message)}
        };
        async function send(type,params={}){
          try{await api('command',{type,...params});notice('Sent to TV')}catch(e){notice(e.message)}
        }
        el('play').onclick=()=>send('toggle_play');
        for(const id of ['prev','next'])el(id).onclick=()=>send(id);
        el('volume').onchange=e=>send('volume',{volume:+e.target.value});
        el('seek').onchange=e=>send('seek',{positionMs:+e.target.value});
        for(const [id,type] of Object.entries({provider:'switch_provider',theme:'ambient_theme',preset:'eq_preset',mode:'sleep_timer'}))
          el(id).onchange=e=>send(type,{[id]:e.target.value});
        for(const opt of Array.from(el('provider').options).slice(0,6))el('target').add(opt.cloneNode(true));
        el('setup').onsubmit=e=>{
          e.preventDefault();const provider=el('target').value,url=el('url').value;
          if(provider==='radio')send('play_radio_url',{url});
          else if(provider==='podcasts')send('play_podcast_rss',{url});
          else send('setup_server_url',{provider,serverUrl:url})
        };
        </script></html>
    """.trimIndent()
    return Response(200, html.toByteArray(), "text/html; charset=utf-8", policy)
}
