var PREFERRED_FROM_EMAIL = "elemental.lalucila@gmail.com";
var SENDER_DISPLAY_NAME = "Elementales Comunidad · Nodo La Lucila";

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({
      status: "ok",
      sheets: ["PEDIDOS", "USUARIOS GESTION", "PROVEEDORES (update_supplier_prices)"],
      emailEnabled: true
    }))
    .setMimeType(ContentService.MimeType.JSON);
}

function formatMoneyARS(n) {
  var num = Math.round(Number(n || 0));
  return "$" + String(num).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function normalizeProductNameKey(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[áàäâ]/g, "a")
    .replace(/[éèëê]/g, "e")
    .replace(/[íìïî]/g, "i")
    .replace(/[óòöô]/g, "o")
    .replace(/[úùüû]/g, "u")
    .replace(/ñ/g, "n")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function sendOrderConfirmationEmail(data, orderId) {
  var toEmail = String(data.clientEmail || data.email || "").trim();
  if (!toEmail || toEmail.indexOf("@") === -1) return false;

  var clientName = String(data.clientName || data.nombre || "Vecin@").trim();
  var nodo = String(data.nodoNombre || data.circuloNombre || "Nodo Loma Verde").trim();
  var payment = String(data.paymentMethod || "Transferencia").trim();
  var notes = String(data.notes || "").trim();
  var itemsArr = Array.isArray(data.items) ? data.items : [];
  var subtotal = Number(data.subtotal || 0);
  var mgmtFee = Number(data.managementFee || 0);
  var mgmtPct = Number(data.managementFeePct || 21);
  var cardTax = Number(data.cardTaxFee || 0);
  var total = Number(data.total || 0);

  var itemsText = itemsArr.map(function(it) {
    return "- " + (it.qty || 1) + "x " + (it.name || it.nombre || "Producto") + " (" + formatMoneyARS(it.total || 0) + ")";
  }).join("\n");

  var itemsHtml = itemsArr.map(function(it) {
    return "<tr>"
      + "<td style='padding:8px 6px;border-bottom:1px solid #ece7df;color:#292524;font-size:13px;'><strong>" + (it.qty || 1) + "x</strong> " + (it.name || it.nombre || "Producto") + "</td>"
      + "<td style='padding:8px 6px;border-bottom:1px solid #ece7df;text-align:right;font-family:monospace;font-weight:bold;color:#292524;font-size:13px;'>" + formatMoneyARS(it.total || 0) + "</td>"
      + "</tr>";
  }).join("");

  var subject = "Pedido #" + orderId + " confirmado - Compra Semanal Elementales";
  var plainBody = [
    "Hola " + clientName + ",",
    "",
    "Recibimos tu pedido #" + orderId + " en la Compra Comunitaria Semanal de Elementales Comunidad.",
    "",
    "Punto de retiro: " + nodo,
    "Forma de pago: " + payment,
    notes ? ("Notas: " + notes) : "",
    "",
    "Detalle de productos:",
    itemsText,
    "",
    subtotal ? ("Subtotal productos (costo directo): " + formatMoneyARS(subtotal)) : "",
    mgmtFee ? ("Gestion compra conjunta (" + mgmtPct + "%): +" + formatMoneyARS(mgmtFee)) : "",
    cardTax ? ("Costo adicional tarjeta (8%): +" + formatMoneyARS(cardTax)) : "",
    "TOTAL ESTIMADO: " + formatMoneyARS(total),
    "",
    "Sobre la nafta compartida ($70.000 dividido entre todxs): al cierre del lunes 15:00 hs te avisamos el valor exacto para confirmar tu pedido sabiendo el total final.",
    "",
    "Si necesitas modificar algo de tu pedido o tenes alguna duda, podes responder directamente a este correo o escribirle a Gonza (Elemental del Nodo La Lucila) al +54 9 3544 53-2549.",
    "",
    "Muchas gracias por ser parte de Elementales Comunidad."
  ].filter(Boolean).join("\n");

  var htmlBody = "<div style='font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;background:#faf7f2;padding:24px;border-radius:14px;color:#292524;'>"
    + "<div style='background:#ffffff;border:1px solid #e7e0d6;border-top:4px solid #4f693e;border-radius:14px;padding:24px;'>"
    + "<p style='margin:0 0 6px;font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#4f693e;'>Elementales Comunidad - Compra Semanal</p>"
    + "<h2 style='margin:0 0 8px;font-size:21px;color:#1c1917;'>Recibimos tu pedido #" + orderId + "</h2>"
    + "<p style='margin:0 0 16px;font-size:14px;color:#57534e;line-height:1.5;'>Hola <strong>" + clientName + "</strong>, este es el comprobante de tu pedido.</p>"
    + "<div style='background:#fcfaf7;border:1px solid #ece7df;border-radius:10px;padding:12px 14px;margin-bottom:16px;font-size:13px;color:#44403c;line-height:1.6;'>"
    + "<div><strong>Punto de retiro:</strong> " + nodo + "</div>"
    + "<div><strong>Forma de pago:</strong> " + payment + "</div>"
    + (notes ? "<div><strong>Notas:</strong> " + notes + "</div>" : "")
    + "</div>"
    + "<table style='width:100%;border-collapse:collapse;margin-bottom:14px;'>" + itemsHtml + "</table>"
    + "<div style='border-top:2px solid #e7e0d6;padding-top:10px;font-size:13px;line-height:1.6;'>"
    + (subtotal ? "<div>Productos (costo directo): <strong>" + formatMoneyARS(subtotal) + "</strong></div>" : "")
    + (mgmtFee ? "<div style='color:#4f693e;'>Gestion compra conjunta (" + mgmtPct + "%): <strong>+" + formatMoneyARS(mgmtFee) + "</strong></div>" : "")
    + (cardTax ? "<div style='color:#92400e;'>Costo adicional tarjeta (8%): <strong>+" + formatMoneyARS(cardTax) + "</strong></div>" : "")
    + "<div style='font-size:16px;font-weight:bold;margin-top:8px;color:#1c1917;'>Total estimado: " + formatMoneyARS(total) + "</div>"
    + "</div>"
    + "<div style='margin-top:16px;background:#f4f7f1;border:1px solid #d5e2cb;border-radius:10px;padding:12px;font-size:12px;color:#354a29;line-height:1.5;'>"
    + "<strong>Nafta compartida ($70.000 entre todxs):</strong> al cierre del <strong>lunes 15:00 hs</strong> te avisamos el valor exacto para confirmar tu pedido sabiendo el total final."
    + "</div>"
    + "<p style='margin:16px 0 0;font-size:12px;color:#57534e;line-height:1.5;'>Si tenes dudas o queres ajustar tu pedido, podes responder a este correo o escribirle a <strong>Gonza (Elemental del Nodo La Lucila)</strong> por WhatsApp al <strong>+54 9 3544 53-2549</strong>.</p>"
    + "</div></div>";

  var opts = {
    name: SENDER_DISPLAY_NAME,
    replyTo: PREFERRED_FROM_EMAIL,
    htmlBody: htmlBody
  };
  try {
    var aliases = GmailApp.getAliases();
    if (aliases && aliases.indexOf(PREFERRED_FROM_EMAIL) !== -1) {
      opts.from = PREFERRED_FROM_EMAIL;
    }
    GmailApp.sendEmail(toEmail, subject, plainBody, opts);
    return true;
  } catch (errMail) {
    try {
      MailApp.sendEmail({ to: toEmail, subject: subject, body: plainBody, htmlBody: htmlBody, name: SENDER_DISPLAY_NAME, replyTo: PREFERRED_FROM_EMAIL });
      return true;
    } catch (e2) {
      return false;
    }
  }
}

function upsertAdminUsersToSheet(ss, usersList) {
  var sheet = ss.getSheetByName("USUARIOS GESTION");
  if (!sheet) {
    sheet = ss.insertSheet("USUARIOS GESTION");
    sheet.appendRow(["Usuario", "Nombre Completo", "WhatsApp / Teléfono", "Email", "Rol", "Paneles Habilitados", "Estado", "Fecha de Alta", "Hora", "Origen", "Notas"]);
  }
  var lastRow = sheet.getLastRow();
  var userMap = {};
  if (lastRow > 1) {
    var existing = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < existing.length; i++) {
      var k = String(existing[i][0] || "").trim().toLowerCase();
      if (k) userMap[k] = i + 2;
    }
  }
  for (var j = 0; j < usersList.length; j++) {
    var u = usersList[j] || {};
    var uname = String(u.username || "").trim().toLowerCase();
    if (!uname) continue;
    var created = u.createdAt ? new Date(u.createdAt) : new Date();
    if (isNaN(created.getTime())) created = new Date();
    var panelsStr = Array.isArray(u.panels) ? u.panels.join(", ") : String(u.panels || "semanal, mensual, nodo");
    var row = [
      uname,
      u.displayName || uname,
      u.phone || "",
      u.email || "",
      u.role || "admin",
      panelsStr,
      u.active === false ? "Pausada" : "Activa",
      Utilities.formatDate(created, "America/Argentina/Buenos_Aires", "dd/MM/yyyy"),
      Utilities.formatDate(created, "America/Argentina/Buenos_Aires", "HH:mm"),
      u.source || "Panel de Gestión",
      u.notes || ""
    ];
    if (userMap[uname]) {
      sheet.getRange(userMap[uname], 1, 1, row.length).setValues([row]);
    } else {
      sheet.appendRow(row);
      userMap[uname] = sheet.getLastRow();
    }
  }
}

function updateSupplierPricesInSheet(ss, payload) {
  var tabName = String(payload.sheetTab || "").trim();
  if (!tabName) return { updated: 0, added: 0, paused: 0, deleted: 0 };

  var schema = String(payload.schema || "standard_12").trim();
  var items = Array.isArray(payload.items) ? payload.items : [];
  var missingNames = Array.isArray(payload.missingNames) ? payload.missingNames : [];
  var missingAction = String(payload.missingAction || "pause").trim();
  var vigenciaStr = String(payload.vigencia || Utilities.formatDate(new Date(), "America/Argentina/Buenos_Aires", "dd/MM/yyyy"));

  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    if (schema === "central_14") {
      sheet.appendRow(["Categoria", "Subcategoría / Aviso", "Producto", "Origen / Productor", "Unidad", "Cantidad (Aprox)", "Certificacion", "Valor Unitario (Costo)", "Valor Cajon / Bulto", "Valor 6+ Unid", "Vigencia", "Estado", "Es Bulto / Cajon", "Precio Nodo (+40% Bulto)"]);
    } else {
      sheet.appendRow(["Categoria", "Subcategoría / Aviso", "Producto", "Origen / Productor", "Unidad", "Cantidad (Aprox)", "Certificacion", "Valor Unitario (Costo)", "Valor Cajon / Bulto", "Valor 6+ Unid", "Vigencia", "Estado"]);
    }
  }

  var nameColIdx = (schema === "vrde_16") ? 7 : ((schema === "stock_local") ? 6 : 3);
  var statusColIdx = (schema === "vrde_16") ? 16 : ((schema === "stock_local") ? 14 : 12);
  var lastRow = sheet.getLastRow();
  var rowMap = {};

  if (lastRow > 1) {
    var existingNames = sheet.getRange(2, nameColIdx, lastRow - 1, 1).getValues();
    for (var i = 0; i < existingNames.length; i++) {
      var nk = normalizeProductNameKey(existingNames[i][0]);
      if (nk && !rowMap[nk]) rowMap[nk] = i + 2;
    }
  }

  var updated = 0, added = 0, paused = 0, deleted = 0;

  for (var j = 0; j < items.length; j++) {
    var it = items[j] || {};
    var matchKey = normalizeProductNameKey(it.matchedName || it.name);
    var rowNum = rowMap[matchKey] || rowMap[normalizeProductNameKey(it.name)];

    if (schema === "stock_local") {
      if (rowNum) {
        if (Number(it.unitPrice || 0) > 0) sheet.getRange(rowNum, 8).setValue(Number(it.unitPrice));
        sheet.getRange(rowNum, 14).setValue("Activo");
        sheet.getRange(rowNum, 15).setValue(vigenciaStr);
        updated++;
      } else {
        var newR = sheet.getLastRow() + 1;
        sheet.getRange(newR, 1, 1, 15).setValues([[
          it.category || "Almacén", it.note || "", it.producer || "", payload.providerName || it.producer || "",
          it.certification || "Agroecológico", it.name, Number(it.qtyAprox || 0), Number(it.unitPrice || 0),
          0.6, "", "=H" + newR + "*I" + newR, "=H" + newR + "+K" + newR, "", "Activo", vigenciaStr
        ]]);
        rowMap[matchKey] = newR;
        added++;
      }
      continue;
    }

    if (schema === "vrde_16") {
      if (rowNum) {
        if (Number(it.unitPrice || 0) > 0) sheet.getRange(rowNum, 9).setValue(Number(it.unitPrice));
        sheet.getRange(rowNum, 16).setValue("Activo");
        updated++;
      } else {
        var slugId = "vrde-" + normalizeProductNameKey(it.name).replace(/\s+/g, "-");
        sheet.appendRow([
          slugId, it.category || "Almacén", it.note || "", it.producer || "VRDE Club", "VRDE Club",
          it.certification || "Agroecológico", it.name, it.unit || "Unidad", Number(it.unitPrice || 0),
          0.1, Math.round(Number(it.unitPrice || 0) * 1.1), 0.05, Math.round(Number(it.unitPrice || 0) * 1.05),
          0, Number(it.unitPrice || 0), "Activo"
        ]);
        added++;
      }
      continue;
    }

    // standard_12 y central_14 (RUMBO ORGANICO, CENTRAL COOPERATIVA, CELIO, etc.)
    var isCentral = (schema === "central_14");
    var isBulkStr = (it.isBulk === "Sí" || (Number(it.cratePrice || 0) > Number(it.unitPrice || 0))) ? "Sí" : "No";
    var baseCols = [
      it.category || "Almacén",
      it.note || "",
      it.name || "",
      it.producer || payload.providerName || "",
      it.unit || "KG",
      it.qtyAprox !== undefined ? it.qtyAprox : "",
      it.certification || "AGRO",
      Number(it.unitPrice || 0),
      Number(it.cratePrice || 0) > 0 ? Number(it.cratePrice) : "",
      "",
      it.vigencia || vigenciaStr,
      "Activo"
    ];

    if (rowNum) {
      if (isCentral) {
        baseCols.push(isBulkStr);
        baseCols.push(isBulkStr === "Sí" ? ("=I" + rowNum + "*140/100") : "");
      }
      sheet.getRange(rowNum, 1, 1, baseCols.length).setValues([baseCols]);
      updated++;
    } else {
      var targetRow = sheet.getLastRow() + 1;
      if (isCentral) {
        baseCols.push(isBulkStr);
        baseCols.push(isBulkStr === "Sí" ? ("=I" + targetRow + "*140/100") : "");
      }
      sheet.getRange(targetRow, 1, 1, baseCols.length).setValues([baseCols]);
      rowMap[matchKey] = targetRow;
      added++;
    }
  }

  // Procesar faltantes (pausar o eliminar)
  if (missingNames.length > 0 && missingAction !== "keep") {
    var rowsToDelete = [];
    for (var m = 0; m < missingNames.length; m++) {
      var mk = normalizeProductNameKey(missingNames[m]);
      var mRow = rowMap[mk];
      if (!mRow) continue;
      if (missingAction === "delete") {
        rowsToDelete.push(mRow);
      } else {
        sheet.getRange(mRow, statusColIdx).setValue("Pausado");
        paused++;
      }
    }
    if (rowsToDelete.length > 0) {
      rowsToDelete.sort(function(a, b) { return b - a; });
      for (var d = 0; d < rowsToDelete.length; d++) {
        sheet.deleteRow(rowsToDelete[d]);
        deleted++;
      }
    }
  }

  return { sheet: tabName, updated: updated, added: added, paused: paused, deleted: deleted };
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var payload = JSON.parse(e.postData.contents || "{}");

    if (payload.action === "update_supplier_prices") {
      var supplierRes = updateSupplierPricesInSheet(ss, payload);
      return ContentService
        .createTextOutput(JSON.stringify({ result: "success", data: supplierRes }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    if (payload.action === "upsert_admin_user" && payload.user) {
      upsertAdminUsersToSheet(ss, [payload.user]);
      return ContentService
        .createTextOutput(JSON.stringify({ result: "success", sheet: "USUARIOS GESTION", count: 1 }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    if (payload.action === "sync_all_admins" && Array.isArray(payload.users)) {
      upsertAdminUsersToSheet(ss, payload.users);
      return ContentService
        .createTextOutput(JSON.stringify({ result: "success", sheet: "USUARIOS GESTION", count: payload.users.length }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var sheet = ss.getSheetByName("PEDIDOS");
    if (!sheet) {
      sheet = ss.insertSheet("PEDIDOS");
      sheet.appendRow(["ID Pedido", "Fecha", "Hora", "Cliente", "Teléfono", "Canal / Tienda", "Detalle de Alimentos", "Cant. Ítems", "Total ($)", "Forma de Pago", "Estado", "Retiro / Círculo", "Notas", "Email"]);
    }
    var isBulkSync = payload.action === "sync_all" && Array.isArray(payload.orders);
    var list = isBulkSync ? payload.orders : [payload];
    var lastRow = sheet.getLastRow();
    var idMap = {};
    if (lastRow > 1) {
      var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        var key = String(ids[i][0] || "").trim();
        if (key) idMap[key] = i + 2;
      }
    }
    for (var j = 0; j < list.length; j++) {
      var data = list[j] || {};
      var orderId = String(data.id || ("ORD-" + (data.number || new Date().getTime()))).trim();
      var isNewOrder = !idMap[orderId];
      var items = Array.isArray(data.items)
        ? data.items.map(function(it){ return (it.qty || 1) + "x " + (it.name || it.nombre || ""); }).join(" | ")
        : String(data.items || "");
      var row = [
        orderId,
        data.dateStr || Utilities.formatDate(new Date(), "America/Argentina/Buenos_Aires", "dd/MM/yyyy"),
        data.timeStr || Utilities.formatDate(new Date(), "America/Argentina/Buenos_Aires", "HH:mm"),
        data.clientName || data.nombre || "Cliente",
        data.clientPhone || data.telefono || "",
        data.storeType || data.tipoCompra || data.type || "Semanal",
        items,
        data.totalItems || (Array.isArray(data.items) ? data.items.length : 1),
        Number(data.total || 0),
        data.paymentMethod || "Transferencia",
        data.status || "Pendiente",
        data.circuloNombre || data.nodoNombre || data.deliveryType || "Nodo Loma Verde",
        data.notes || "",
        data.clientEmail || data.email || ""
      ];
      if (idMap[orderId]) {
        sheet.getRange(idMap[orderId], 1, 1, row.length).setValues([row]);
      } else {
        sheet.appendRow(row);
        idMap[orderId] = sheet.getLastRow();
      }
      if (!isBulkSync && isNewOrder) {
        sendOrderConfirmationEmail(data, orderId);
      }
    }
    return ContentService
      .createTextOutput(JSON.stringify({ result: "success", sheet: "PEDIDOS", count: list.length }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}
