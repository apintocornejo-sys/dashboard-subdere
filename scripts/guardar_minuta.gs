/**
 * Guardado de la Minuta (datos adicionales de un proyecto) del Dashboard SUBDERE Coquimbo.
 *
 * Permite que CUALQUIERA que ya ingresó al dashboard (es decir, que Google confirma que puede LEER los datos)
 * edite una minuta con un solo inicio de sesión. El script escribe el archivo en nombre de la persona, y
 * ella no necesita ser editora en Drive ni conceder permisos de escritura sobre su propio Drive.
 *
 * INSTALACIÓN (una sola vez, con la cuenta DUEÑA del archivo subdere_datos_extra.json = apinto.cornejo@gmail.com):
 *  1. script.google.com → Nuevo proyecto → pegar este archivo como Code.gs.
 *  2. Ejecutar la función «autorizar» una vez y aceptar los permisos (Drive y conexión a servicios externos).
 *  3. Implementar → Nueva implementación → tipo «Aplicación web».
 *       Ejecutar como: Yo      ·      Quién tiene acceso: Cualquier usuario
 *  4. Copiar la URL de la aplicación web (termina en /exec) y pegarla en el dashboard (URL_GUARDAR_MINUTA).
 *  Si cambias este código: Implementar → Administrar implementaciones → Editar → Nueva versión (la URL se mantiene).
 *
 * SEGURIDAD
 *  - El correo NO se toma de lo que diga la página: se verifica con Google a partir del token del usuario.
 *  - Solo acepta tokens emitidos para el dashboard (CLIENT_ID) y de cuentas que Google deja leer el archivo de datos.
 *  - Solo se pueden modificar los campos de la lista CAMPOS (con largo máximo); el resto del archivo queda intacto.
 *  - Cada cambio queda en el historial (quién, cuándo y valor anterior).
 */
const CLIENT_ID = '263773563980-qri1cqlqnk4kirtqmv2en0nblmmlqm1u.apps.googleusercontent.com';
const FILE_ID = '1oThL9AfQ1_3i_h676ORmL6MSAi58VF7Z';   // subdere_datos_extra.json
const CAMPOS = ['estado_real', 'avance_fisico', 'fecha_venc_garantia', 'contrato_plataforma', 'evento', 'profesional', 'revisiones',
  'fecha_transferencia', 'contacto_nombre', 'contacto_telefono', 'contacto_correo', 'descripcion', 'observaciones',
  'emp_mujer', 'emp_hombre', 'emp_total'];
const LARGO_MAX = 4000;

function autorizar() {
  DriveApp.getFileById(FILE_ID).getName();
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?access_token=x', { muteHttpExceptions: true });
}

function doGet() { return salida({ ok: true, mensaje: 'guardar_minuta activo' }); }

function salida(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doPost(e) {
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!d.token) return salida({ ok: false, error: 'sin_token' });
    const id = String(d.id_proyecto || '').trim();
    if (!id || id.length > 120 || id === '__proto__' || id === 'constructor' || id === 'prototype') return salida({ ok: false, error: 'proyecto_invalido' });

    // 1) Identidad verificada por Google (no por la página)
    const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(d.token), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return salida({ ok: false, error: 'token_invalido' });
    const t = JSON.parse(r.getContentText());
    if (t.aud !== CLIENT_ID && t.azp !== CLIENT_ID) return salida({ ok: false, error: 'app_distinta' });
    const email = String(t.email || '').toLowerCase();
    if (!email) return salida({ ok: false, error: 'sin_correo' });

    // 2) Solo quien Google deja LEER el archivo de datos (mismo control de acceso del dashboard)
    const acc = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + FILE_ID + '?fields=id&supportsAllDrives=true',
      { headers: { Authorization: 'Bearer ' + d.token }, muteHttpExceptions: true });
    if (acc.getResponseCode() !== 200) return salida({ ok: false, error: 'sin_acceso_a_los_datos' });

    // 3) Campos permitidos y saneados
    const campos = {};
    const entrada = d.campos || {};
    for (var i = 0; i < CAMPOS.length; i++) {
      var k = CAMPOS[i];
      if (!(k in entrada)) continue;
      var v = entrada[k];
      if (k === 'avance_fisico') {
        if (v === '' || v === null) { campos[k] = ''; continue; }
        v = Number(v);
        if (!isFinite(v) || v < 0 || v > 100) return salida({ ok: false, error: 'avance_fuera_de_rango' });
        campos[k] = v;
      } else if (k === 'emp_mujer' || k === 'emp_hombre' || k === 'emp_total') {
        if (v === '' || v === null) { campos[k] = ''; continue; }
        v = Number(v);
        if (!isFinite(v) || v < 0 || v > 1000000 || Math.floor(v) !== v) return salida({ ok: false, error: 'empleo_invalido' });
        campos[k] = v;
      } else {
        campos[k] = String(v === null || v === undefined ? '' : v).slice(0, LARGO_MAX);
      }
    }

    // El total de empleo siempre es hombres + mujeres (no se confía en lo que envía el navegador)
    if ('emp_mujer' in campos || 'emp_hombre' in campos) {
      campos.emp_total = (Number(campos.emp_mujer) || 0) + (Number(campos.emp_hombre) || 0);
      if (campos.emp_mujer === '' && campos.emp_hombre === '') campos.emp_total = '';
    }

    // 4) Lee-modifica-escribe con candado (evita que dos personas se pisen)
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      const archivo = DriveApp.getFileById(FILE_ID);
      const remoto = JSON.parse(archivo.getBlob().getDataAsString('UTF-8'));
      if (!remoto || typeof remoto !== 'object' || Array.isArray(remoto)) return salida({ ok: false, error: 'archivo_formato_inesperado' });
      const actual = Object.prototype.hasOwnProperty.call(remoto, id) ? remoto[id] : {};
      if (!d.forzar && typeof d.snapshot === 'string' && JSON.stringify(actual) !== d.snapshot) {
        return salida({ ok: false, conflicto: true, remoto: actual });
      }
      const antes = {};
      CAMPOS.forEach(function (c) { if (c in campos && String(actual[c] === undefined ? '' : actual[c]) !== String(campos[c])) antes[c] = actual[c] === undefined ? '' : actual[c]; });
      const ahora = new Date();
      const historial = Array.isArray(actual.historial_cambios) ? actual.historial_cambios.slice(-19) : [];
      if (Object.keys(antes).length) historial.push({ en: ahora.toISOString(), por: email, antes: antes });
      const registro = Object.assign({}, actual, campos, {
        actualizado: Utilities.formatDate(ahora, 'America/Santiago', 'dd-MM-yyyy HH:mm:ss'),
        ultima_edicion_por: email,
        historial_cambios: historial,
      });
      remoto[id] = registro;
      archivo.setContent(JSON.stringify(remoto));
      return salida({ ok: true, registro: registro });
    } finally { lock.releaseLock(); }
  } catch (err) {
    return salida({ ok: false, error: 'error_interno: ' + String(err && err.message || err).slice(0, 200) });
  }
}
