import React, { useState } from "react";
import { useAuth } from "../AuthContext";
import { useTranslation } from "react-i18next";
import "./BotonRegistroCentralNOC.css";

export default function BotonRegistroCentralNOC({ onConfigRestored }) {
  const { user } = useAuth();
  const { i18n } = useTranslation();
  const isEn = i18n.language?.startsWith("en");

  const rolActual = String(user?.rol || "").toLowerCase().trim();
  if (rolActual !== "superadmin") return null;

  const [abierto, setAbierto] = useState(false);
  const [tab, setTab] = useState("registro");
  const [cargando, setCargando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [inventario, setInventario] = useState(null);
  const [estadoCapsula, setEstadoCapsula] = useState(null);
  const [uuidActual, setUuidActual] = useState("");
  const [uuidRecuperar, setUuidRecuperar] = useState("");
  const [importarDbEnRestore, setImportarDbEnRestore] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");

  const [form, setForm] = useState({
    cliente_nombre: "",
    ciudad: "",
    pais: "",
    contacto_sitio: "",
    central_noc_url: "",
    regenerar_uuid: false,
  });

  const apiBase = window.location.origin.includes(":5173")
    ? "http://192.168.5.21:8000"
    : window.location.origin;

  const cargarEstadoNodo = async () => {
    setCargando(true);
    try {
      const token = user?.token || localStorage.getItem("token") || "";
      const res = await fetch(`${apiBase}/api/noc/config-nodo`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(
          data.detail || (isEn ? "Error reading local inventory" : "Error leyendo inventario local")
        );

      setUuidActual(data.identidad?.server_uuid || "");
      setInventario(data.inventario_detectado || null);
      setEstadoCapsula(data.estado_capsula || null);
      setForm({
        cliente_nombre: data.identidad?.cliente_nombre || "",
        ciudad: data.identidad?.ciudad || "",
        pais: data.identidad?.pais || "",
        contacto_sitio: data.identidad?.contacto_sitio || "",
        central_noc_url: data.identidad?.central_noc_url || "",
        regenerar_uuid: false,
      });
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setCargando(false);
    }
  };

  const abrirModal = async () => {
    setAbierto(true);
    setResultado(null);
    setErrorMsg("");
    await cargarEstadoNodo();
  };

  const handleSincronizar = async (e) => {
    e.preventDefault();
    setEnviando(true);
    setResultado(null);
    setErrorMsg("");

    try {
      const token = user?.token || localStorage.getItem("token") || "";
      const res = await fetch(`${apiBase}/api/noc/registrar-inventario`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(
          data.detail || (isEn ? "Could not register server" : "No se pudo registrar el servidor")
        );

      setUuidActual(data.server_uuid || uuidActual);
      setInventario(data.inventario_enviado || inventario);
      setForm((prev) => ({ ...prev, regenerar_uuid: false }));
      setResultado(
        isEn
          ? `Server registered, inventoried, and backed up to NAS (UUID: ${data.server_uuid}).`
          : data.mensaje
      );
      await cargarEstadoNodo();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setEnviando(false);
    }
  };

  const handleGenerarCapsula = async () => {
    setEnviando(true);
    setResultado(null);
    setErrorMsg("");
    try {
      const token = user?.token || localStorage.getItem("token") || "";
      const res = await fetch(`${apiBase}/api/noc/generar-capsula`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(
          data.detail || (isEn ? "Error generating capsule" : "Error generando cápsula")
        );
      setResultado(
        isEn
          ? `Full migration capsule generated on NAS (${data.db_snapshot_kb} KB).`
          : data.mensaje
      );
      await cargarEstadoNodo();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setEnviando(false);
    }
  };

  const handleRestaurar = async (origen) => {
    setEnviando(true);
    setResultado(null);
    setErrorMsg("");
    try {
      const token = user?.token || localStorage.getItem("token") || "";
      const res = await fetch(`${apiBase}/api/noc/restaurar-capsula`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          origen,
          incluir_base_datos: origen === "nas" ? importarDbEnRestore : false,
          server_uuid_objetivo: uuidRecuperar.trim() || uuidActual,
        }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(
          data.detail || (isEn ? "Error restoring configuration" : "Error restaurando configuración")
        );
      setResultado(
        isEn
          ? `Configuration successfully restored from ${origen === "nas" ? "External NAS" : "Central NOC"}.`
          : data.mensaje
      );
      if (typeof onConfigRestored === "function") onConfigRestored();
      await cargarEstadoNodo();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className="noc-reg-trigger-btn"
        onClick={abrirModal}
      >
        <span>🛰️</span>
        <span>{isEn ? "NOC Registry & Lifecycle" : "Registro NOC y Ciclo de Vida"}</span>
      </button>

      {abierto && (
        <div className="noc-reg-backdrop" onClick={() => setAbierto(false)}>
          <div className="noc-reg-modal" onClick={(e) => e.stopPropagation()}>
            <div className="noc-reg-header">
              <h3>
                🛰️{" "}
                {isEn
                  ? "MI_PACS Central — Inventory & Server Lifecycle"
                  : "MI_PACS Central — Inventario y Ciclo de Vida"}
              </h3>
              <button
                type="button"
                className="noc-reg-close"
                onClick={() => setAbierto(false)}
              >
                ✕
              </button>
            </div>

            <div
              style={{
                display: "flex",
                gap: "8px",
                padding: "10px 20px",
                background: "#090c12",
                borderBottom: "1px solid rgba(255,255,255,0.08)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setTab("registro");
                  setResultado(null);
                  setErrorMsg("");
                }}
                className={tab === "registro" ? "noc-reg-btn-submit" : "noc-reg-btn-cancel"}
              >
                {isEn ? "1. Global Registration & Inventory" : "1. Registro e Inventario Global"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab("capsula");
                  setResultado(null);
                  setErrorMsg("");
                }}
                className={tab === "capsula" ? "noc-reg-btn-submit" : "noc-reg-btn-cancel"}
              >
                {isEn ? "2. 5-Year Handover & Recovery Capsule" : "2. Cápsula 5 Años y Recuperación"}
              </button>
            </div>

            <div className="noc-reg-body">
              {cargando ? (
                <div style={{ color: "#fbbf24", fontSize: "13px" }}>
                  {isEn
                    ? "Scanning server hardware, NAS, DICOM, and database..."
                    : "Escaneando hardware, NAS, motor DICOM y base de datos..."}
                </div>
              ) : tab === "registro" ? (
                <form
                  onSubmit={handleSincronizar}
                  style={{ display: "flex", flexDirection: "column", gap: "13px" }}
                >
                  <div className="noc-reg-grid-form">
                    <div className="noc-reg-field full">
                      <label>
                        {isEn
                          ? "Hospital / Clinic Name"
                          : "Nombre de la Institución / Clínica"}
                      </label>
                      <input
                        type="text"
                        required
                        value={form.cliente_nombre}
                        onChange={(e) =>
                          setForm({ ...form, cliente_nombre: e.target.value })
                        }
                      />
                    </div>

                    <div className="noc-reg-field">
                      <label>
                        {isEn
                          ? "City (blank = IP auto-detect)"
                          : "Ciudad (vacío = autodetección IP)"}
                      </label>
                      <input
                        type="text"
                        value={form.ciudad}
                        onChange={(e) => setForm({ ...form, ciudad: e.target.value })}
                        placeholder="Auto"
                      />
                    </div>

                    <div className="noc-reg-field">
                      <label>
                        {isEn
                          ? "Country (blank = IP auto-detect)"
                          : "País (vacío = autodetección IP)"}
                      </label>
                      <input
                        type="text"
                        value={form.pais}
                        onChange={(e) => setForm({ ...form, pais: e.target.value })}
                        placeholder="Auto"
                      />
                    </div>

                    <div className="noc-reg-field">
                      <label>
                        {isEn ? "On-Site IT Contact" : "Contacto Técnico / Admin en Sitio"}
                      </label>
                      <input
                        type="text"
                        value={form.contacto_sitio}
                        onChange={(e) =>
                          setForm({ ...form, contacto_sitio: e.target.value })
                        }
                      />
                    </div>

                    <div className="noc-reg-field">
                      <label>
                        {isEn
                          ? "Central NOC Endpoint URL"
                          : "URL de Central de Monitoreo NOC"}
                      </label>
                      <input
                        type="text"
                        required
                        value={form.central_noc_url}
                        onChange={(e) =>
                          setForm({ ...form, central_noc_url: e.target.value })
                        }
                      />
                    </div>
                  </div>

                  {inventario && (
                    <div className="noc-reg-inv-box">
                      <div className="noc-reg-inv-title">
                        📋{" "}
                        {isEn
                          ? `Detected Inventory (UUID: ${uuidActual})`
                          : `Inventario Detectado (UUID: ${uuidActual})`}
                      </div>
                      <div className="noc-reg-inv-list">
                        <span>
                          Hostname: <b>{inventario.hostname}</b>
                        </span>
                        <span>
                          OS: <b>{inventario.so_info}</b>
                        </span>
                        <span>
                          CPU:{" "}
                          <b>
                            {inventario.nucleos_cpu} cores ({inventario.cpu_pct}%)
                          </b>
                        </span>
                        <span>
                          RAM:{" "}
                          <b>
                            {inventario.ram_total_gb} GB ({inventario.ram_pct}%)
                          </b>
                        </span>
                        <span>
                          NAS:{" "}
                          <b>
                            {inventario.disco_nas_libre_gb} /{" "}
                            {inventario.disco_nas_total_gb} GB
                          </b>
                        </span>
                        <span>
                          DICOM:{" "}
                          <b>
                            {inventario.ae_title_dicom} :{inventario.puerto_dicom} (
                            {inventario.dicom_activo ? "ONLINE" : "DOWN"})
                          </b>
                        </span>
                        <span>
                          {isEn ? "Historical Studies:" : "Estudios Históricos:"}{" "}
                          <b>{inventario.total_estudios_historico}</b>
                        </span>
                        <span>
                          {isEn ? "Historical Patients:" : "Pacientes Históricos:"}{" "}
                          <b>{inventario.total_pacientes_historico}</b>
                        </span>
                      </div>
                    </div>
                  )}

                  <label className="noc-reg-checkbox-row">
                    <input
                      type="checkbox"
                      checked={form.regenerar_uuid}
                      onChange={(e) =>
                        setForm({ ...form, regenerar_uuid: e.target.checked })
                      }
                    />
                    <span>
                      {isEn
                        ? "Generate brand-new Server UUID (ONLY if cloned from another hospital)"
                        : "Generar nuevo UUID único (SOLO si este disco fue clonado de otro hospital)"}
                    </span>
                  </label>

                  {resultado && <div className="noc-reg-alert-ok">✅ {resultado}</div>}
                  {errorMsg && <div className="noc-reg-alert-err">⚠️ {errorMsg}</div>}

                  <div
                    className="noc-reg-footer"
                    style={{
                      padding: "8px 0 0",
                      borderTop: "none",
                      background: "transparent",
                    }}
                  >
                    <button
                      type="button"
                      className="noc-reg-btn-cancel"
                      onClick={() => setAbierto(false)}
                    >
                      {isEn ? "Close" : "Cerrar"}
                    </button>
                    <button
                      type="submit"
                      className="noc-reg-btn-submit"
                      disabled={enviando}
                    >
                      {enviando
                        ? isEn
                          ? "Syncing..."
                          : "Sincronizando..."
                        : isEn
                          ? "🛰️ Register & Sync Inventory"
                          : "🛰️ Registrar e Inventariar Ahora"}
                    </button>
                  </div>
                </form>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                  <div className="noc-reg-inv-box">
                    <div className="noc-reg-inv-title">
                      📦{" "}
                      {isEn
                        ? "NAS External Recovery Capsule Status"
                        : "Estado de Cápsula en Disco NAS Externo"}
                    </div>
                    <div style={{ fontSize: "12.5px", color: "#e2e8f0", lineHeight: 1.6 }}>
                      <div>
                        {isEn ? "Protected path:" : "Ruta protegida:"}{" "}
                        <b>{estadoCapsula?.ruta || "/mnt/nas_externo/_mipacs_sys_recovery"}</b>
                      </div>
                      <div>
                        {isEn ? "Identity & Settings:" : "Identidad y Configuración:"}{" "}
                        <b>
                          {estadoCapsula?.existe_identidad
                            ? isEn
                              ? `✅ Backed up (UUID: ${estadoCapsula?.uuid_en_nas})`
                              : `✅ Respaldada (UUID: ${estadoCapsula?.uuid_en_nas})`
                            : isEn
                              ? "⚠️ Pending"
                              : "⚠️ Pendiente"}
                        </b>
                      </div>
                      <div>
                        {isEn ? "Database Snapshot:" : "Snapshot Base de Datos:"}{" "}
                        <b>
                          {estadoCapsula?.existe_db
                            ? isEn
                              ? `✅ Available (${estadoCapsula?.db_kb} KB)`
                              : `✅ Disponible (${estadoCapsula?.db_kb} KB)`
                            : isEn
                              ? "⚠️ Pending"
                              : "⚠️ Pendiente"}
                        </b>
                      </div>
                      <div>
                        {isEn ? "Last updated:" : "Última actualización:"}{" "}
                        <b>
                          {estadoCapsula?.fecha_capsula ||
                            (isEn ? "Not generated yet" : "Sin generar")}
                        </b>
                      </div>
                    </div>
                  </div>

                  <div
                    className="noc-reg-inv-box"
                    style={{ borderColor: "rgba(251,191,36,0.35)" }}
                  >
                    <div className="noc-reg-inv-title">
                      1️⃣{" "}
                      {isEn
                        ? "Step before Hardware Replacement (Old Server)"
                        : "Paso previo a Cambio de Servidor (Equipo Saliente)"}
                    </div>
                    <p style={{ fontSize: "12px", color: "#94a3b8", margin: "0 0 10px" }}>
                      {isEn
                        ? "Exports UUID, institutional settings, and full PostgreSQL database snapshot to NAS without touching daily 1:00 AM modality folders."
                        : "Exporta UUID, configuración institucional y base de datos PostgreSQL al NAS sin tocar tus carpetas diarias de la 1:00 AM."}
                    </p>
                    <button
                      type="button"
                      className="noc-reg-btn-submit"
                      onClick={handleGenerarCapsula}
                      disabled={enviando}
                    >
                      {enviando
                        ? isEn
                          ? "Processing..."
                          : "Procesando..."
                        : isEn
                          ? "📦 Generate Full Capsule Now"
                          : "📦 Generar Cápsula Completa Ahora"}
                    </button>
                  </div>

                  <div className="noc-reg-inv-box">
                    <div className="noc-reg-inv-title">
                      2️⃣{" "}
                      {isEn
                        ? "Restore Configuration or Migrate to New Hardware"
                        : "Restaurar Configuración o Migrar a Servidor Nuevo"}
                    </div>
                    <label
                      className="noc-reg-checkbox-row"
                      style={{ marginBottom: "10px" }}
                    >
                      <input
                        type="checkbox"
                        checked={importarDbEnRestore}
                        onChange={(e) => setImportarDbEnRestore(e.target.checked)}
                      />
                      <span>
                        {isEn
                          ? "Also import PostgreSQL database records from NAS (check ONLY on brand-new replacement server)"
                          : "Importar también registros de base de datos PostgreSQL desde NAS (marcar SOLO en servidor nuevo de reemplazo)"}
                      </span>
                    </label>
                    <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="noc-reg-btn-submit"
                        onClick={() => handleRestaurar("nas")}
                        disabled={enviando}
                      >
                        {isEn
                          ? "♻️ Restore from External NAS"
                          : "♻️ Restaurar desde NAS Externo"}
                      </button>
                      <button
                        type="button"
                        className="noc-reg-btn-cancel"
                        onClick={() => handleRestaurar("central")}
                        disabled={enviando}
                      >
                        {isEn
                          ? "☁️ Recover Config from Central NOC"
                          : "☁️ Recuperar Config desde Central NOC"}
                      </button>
                    </div>
                    <div className="noc-reg-field" style={{ marginTop: "10px" }}>
                      <label>
                        {isEn
                          ? "Historical UUID to recover from Central (optional if public IP matches):"
                          : "UUID histórico a recuperar desde Central (opcional si coincide la IP pública):"}
                      </label>
                      <input
                        type="text"
                        value={uuidRecuperar}
                        onChange={(e) => setUuidRecuperar(e.target.value)}
                        placeholder={uuidActual}
                      />
                    </div>
                  </div>

                  {resultado && <div className="noc-reg-alert-ok">✅ {resultado}</div>}
                  {errorMsg && <div className="noc-reg-alert-err">⚠️ {errorMsg}</div>}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}