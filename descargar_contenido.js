#!/usr/bin/env node
// descargar_contenido.js - Alias retrocompatible hacia descargar_media_post.js
const mediaPost = require('./descargar_media_post.js');

function runAlias() {
  console.log('[Aviso] descargar_contenido.js fue desdoblado en descargar_media_post.js y descargar_media_comments.js.');
  console.log('        Ejecutando descargar_media_post.js...\n');
  return mediaPost.main();
}

module.exports = { runAlias };

if (require.main === module) {
  runAlias().catch(err => {
    console.error('\nError fatal:', err);
    process.exit(1);
  });
}
