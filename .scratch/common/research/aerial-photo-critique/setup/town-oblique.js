const c = window.city.options.center, w = window.world; const a = 35*Math.PI/180;
const cx = c[0] + Math.cos(a)*260, cz = c[1] + Math.sin(a)*260;
const gx = c[0] - Math.cos(a)*250, gz = c[1] - Math.sin(a)*250;
const y0 = w.height(c[0], c[1]);
window.__DEMO_SHOT__.setCamera([cx, Math.max(w.height(cx,cz), y0) + 75, cz], [gx, w.height(gx,gz) + 5, gz]);
window.camera.far = Math.max(window.camera.far, 60000); window.camera.updateProjectionMatrix();
return { size: window.city.options.size, center: c, y0, near: window.camera.near, far: window.camera.far };
