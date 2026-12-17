/* ============================================================
   豆包在线版专用：把内嵌的 h5.glb（base64）在首次需要时解码为 Blob URL，
   并接管 THREE.GLTFLoader.prototype.load('h5.glb')，无需运行时再请求 .glb 文件。
   ============================================================ */
(function () {
  'use strict';
  if (!window.__HQL_GLB_B64 || !window.THREE || !window.THREE.GLTFLoader) return;
  var blobUrl = '';

  function buildUrl() {
    if (blobUrl) return blobUrl;
    var b64 = window.__HQL_GLB_B64;
    var bin = atob(b64);
    window.__HQL_GLB_B64 = null; // 释放 base64 字符串占用的内存
    b64 = null;
    var len = bin.length;
    var u8 = new Uint8Array(len);
    for (var i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    bin = null;
    var blob = new Blob([u8], { type: 'model/gltf-binary' });
    u8 = null;
    blobUrl = URL.createObjectURL(blob);
    return blobUrl;
  }

  try {
    var proto = window.THREE.GLTFLoader.prototype;
    var origLoad = proto.load;
    proto.load = function (url, onLoad, onProgress, onError) {
      if (url === 'h5.glb') {
        try { url = buildUrl(); }
        catch (e) {
          if (typeof onError === 'function') { try { onError(e); } catch (_) {} }
          return;
        }
      }
      return origLoad.call(this, url, onLoad, onProgress, onError);
    };
    window.__HQL_GLB_INLINE__ = true;
  } catch (e) {
    try { console.log('JSERR glb inline failed ' + (e && e.message ? e.message : e)); } catch (_) {}
  }
})();