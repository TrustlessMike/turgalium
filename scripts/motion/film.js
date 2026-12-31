// The film uses the same GSAP playhead and network paths as the interactive scene.
async (frames) => {
  const { gsap } = await import('/vendor/gsap.js?v=1');
  const orbit = gsap.getById('turgalium-orbit');
  window.__turgaliumHeroScene.setPaused(true);
  orbit.pause(0);
  const stage = document.querySelector('#turgaliumHeroCanvas');
  const studio = document.createElement('main');
  studio.id = 'studio';
  studio.innerHTML = [
    '<div class="halo"></div><canvas id="flow" width="1920" height="1080"></canvas>',
    '<div class="intro"><strong class="gradient">30+</strong><span>networks.</span></div>',
    '<div class="sweep"><span>One</span><span class="gradient">sweep.</span></div>',
    '<img class="tile sol" src="/art/sol-tile.webp"><img class="tile usdc" src="/art/usdc-tile.webp">',
    '<div class="result"><div>Receive <span class="gradient">SOL or USDC.</span></div><small>On Solana.</small></div>',
    '<div class="outro"><div class="brand"><canvas></canvas><span>Turgalium</span></div>',
    '<small>Bring every chain home to Solana.</small></div>',
  ].join('');
  document.body.append(studio);
  studio.insertBefore(stage, studio.querySelector('.intro'));
  const camera = frames.map(data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    return image;
  });
  await Promise.all([...camera, ...studio.querySelectorAll('img')].map(i => i.decode()));
  await document.fonts.load('800 144px "Plus Jakarta Sans"');
  await document.fonts.ready;

  const brand = studio.querySelector('.brand canvas').getContext('2d');
  const side = camera[0].naturalWidth;
  brand.canvas.width = brand.canvas.height = side;
  const ctx = studio.querySelector('#flow').getContext('2d');
  const spectrum = ctx.createLinearGradient(0,0,1920,0);
  spectrum.addColorStop(0,'#a4a8ac');
  spectrum.addColorStop(.38,'#686c70');
  spectrum.addColorStop(.65,'#ba9962');
  spectrum.addColorStop(1,'#edcb88');
  const mix = { light: .76 };
  // Phase-shifted filaments turn together as the camera reframes the orbits.
  function drawLight(t) {
    ctx.clearRect(0,0,1920,1080);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = spectrum;
    for (let bank = 0; bank < 2; bank++) {
      for (let i=0; i<54; i++) {
        const f = i / 53;
        const phase = t*.53 + f*1.46 + bank*2.9;
        const wave = x => 540 + 235 * Math.sin(x*.0029 + phase)
          + 150 * Math.sin(x*.004 - t*.49 + f*.9 + bank*2)
          + (f-.5)*210 + (bank ? -1 : 1)*120;
        ctx.beginPath();
        for (let x=-12; x<1940; x+=12) ctx.lineTo(x,wave(x));
        ctx.globalAlpha = (.04 + .115*f) * mix.light;
        ctx.lineWidth = i%12 === 0 ? 2.4 : 1.1;
        ctx.stroke();
        const x = ((t*(75+i%6*28) + i*917 + bank*510) % 1960)-20;
        ctx.beginPath();
        ctx.arc(x,wave(x),i%4 === 0 ? 2.9 : 1.45,0,Math.PI*2);
        ctx.globalAlpha = mix.light*.81;
        ctx.fillStyle = i%3 === 0 ? '#f4f4f2' : spectrum;
        ctx.fill();
      }
    }
  }

  const film = gsap.timeline({paused:true, defaults:{ ease:'power3.inOut' }});
  const stack = stage.querySelector('#tg-hero-solana-home').parentNode;
  // Wrap the SVG translation so the zoom always pivots around the tile.
  const zoom = document.createElementNS('http://www.w3.org/2000/svg','g');
  stack.before(zoom);
  zoom.append(stack);
  film.fromTo(stage, {scale:1.14},{scale:1.025,duration:2.67,ease:'power3.out'},0)
    .from('.intro > *',{scale:.9,opacity:.8,y:16,stagger:.13,duration:.72,ease:'power3.out'},0)
    .to('.intro',{scale:.62,opacity:0,duration:.49,ease:'power2.in'},2.39)
    .from(zoom,{scale:.3,opacity:0,svgOrigin:'320 259',duration:.73,ease:'power3.out'},2.82)
    .from('.tg-routes',{opacity:0,duration:.68},2.65)
    .to(stage,{x:409,scale:.95,duration:1.14},2.59)
    .to('.halo',{x:409,duration:1.14},2.59)
    .to(mix,{light:.38,duration:1},2.66)
    .from('.sweep span',{x:-82,opacity:0,duration:.72,stagger:.13,ease:'power3.out'},3.18)
    .to('.sweep span',{x:-80,opacity:0,duration:.58,stagger:.09,ease:'power2.in'},5.42)
    .to(stage,{x:0,scale:1.10,duration:1.10},5.51)
    .to('.halo',{x:0,duration:1.10},5.51)
    .to(stage,{opacity:0,duration:.43},6.29)
    .to(mix,{light:.91,duration:1},5.68)
    .fromTo('.sol',{opacity:0,x:0,y:170},{opacity:1,x:-287,y:-7,duration:.9,ease:'power3.out'},6.41)
    .fromTo('.usdc',{opacity:0,x:0,y:170},{opacity:1,x:287,y:-7,duration:.9,ease:'power3.out'},6.41)
    .to('.tile',{y:-33,stagger:.22,duration:1.6,ease:'sine.inOut'},7.31)
    .from('.result > *',{y:46,opacity:0,stagger:.15,duration:.74,ease:'power3.out'},6.81)
    .to('.result',{y:49,opacity:0,duration:.54},9.60)
    .to('.tile',{x:0,y:172,scale:.87,duration:.79},9.60)
    .to('.tile',{opacity:0,duration:.32},10.08)
    .to(mix,{light:.41,duration:1.62},9.91)
    .from('.brand canvas',{x:360,y:120,scale:2.3,duration:1.26},10.27)
    .from('.brand canvas',{opacity:0,duration:.24},10.19)
    .from('.brand span',{x:64,opacity:0,duration:.72,ease:'power2.out'},11.05)
    .from('.outro small',{opacity:0,y:26,duration:.69,ease:'power2.out'},11.42);
  window.frameAt = t => {
    orbit.time(Math.min(11.99,t));
    film.time(t);
    drawLight(t);
    const index = Math.max(0,Math.min(camera.length-1,Math.round((t-10.2)*30)));
    brand.clearRect(0,0,side,side);
    brand.drawImage(camera[index],0,0);
    gsap.ticker.sleep();
  };
}
