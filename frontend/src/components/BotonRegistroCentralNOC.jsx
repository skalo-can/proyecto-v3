import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import "./BotonSoporteNOC.css";

const isLocalhost =
  window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1";

const API_BASE = isLocalhost
  ? "http://localhost:8000"
  : import.meta.env.VITE_API_URL || window.API_URL || window.location.origin;

function traducirEstado(estado, isEn) {
  const mapa = {
    ABIERTO: isEn ? "OPEN" : "ABIERTO",
    ASIGNADO: isEn ? "ASSIGNED" : "ASIGNADO",
    EN_PROCESO: isEn ? "IN PROGRESS" : "EN PROCESO",
    ESPERANDO_CLINICA: isEn ? "WAITING CLINIC" : "ESPERANDO RESPUESTA",
    RESUELTO: isEn ? "RESOLVED" : "RESUELTO",
  };
  return mapa[estado] || estado;
}

export default function BotonSoporteNOC() {
  const { i18n } = useTranslation();
  const isEn = (i18n.language || localStorage.getItem("i18nextLng") || "es")
    .toLowerCase()
    .startsWith("en");

  const [abierto, setAbierto] = useState(false);
  const [vista, setVista] = useState("nuevo"); // "nuevo" | "chat"
  const [modulo, setModulo] = useState("VISOR_MPR3D");
  const [prioridad, setPrioridad] = useState("ALTA");
  const [descripcion, setDescripcion] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  // Bandeja de tickets y chat en vivo
  const [tickets, setTickets] = useState([]);
  const [cargandoTickets, setCargandoTickets] = useState(false);
  const [ticketActivo, setTicketActivo] = useState(null);
  const [detalleChat, setDetalleChat] = useState({
    estado: "",
    tecnico_asignado: "",
    mensajes: [],
  });
  const [nuevoMensajeChat, setNuevoMensajeChat] = useState("");
  const [enviandoChat, setEnviandoChat] = useState(false);
  const [errorChat, setErrorChat] = useState("");
  const chatEndRef = useRef(null);

  const getToken = () => {
    const rawToken =
      localStorage.getItem("access_token") || localStorage.getItem("token") || "";
    return rawToken.replace(/['"]+/g, "").trim();
  };

  const recolectarDiagnosticoCliente = () => {
    let gpuInfo = "N/A";
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2");
      if (gl) {
        const max3d = gl.getParameter(gl.MAX_3D_TEXTURE_SIZE);
        const renderer = gl.getParameter(gl.RENDERER);
        gpuInfo = `WebGL2 OK | MAX_3D_TEX=${max3d} | ${renderer}`;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } else {
        gpuInfo = "WebGL2 DISABLED";
      }
    } catch (e) {}

    return {
      url: window.location.href,
      idioma: isEn ? "en" : "es",
      userAgent: navigator.userAgent,
      resolucion: `${window.innerWidth}x${window.innerHeight}`,
      sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
      gpu: gpuInfo,
    };
  };

  const cargarTickets = async (seleccionarCodigo = null) => {
    setCargandoTickets(true);
    setErrorChat("");
    try {
      const res = await fetch(`${API_BASE}/api/noc/mis-tickets`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error cargando tickets");
      const lista = data.tickets || [];
      setTickets(lista);

      if (seleccionarCodigo) {
        setTicketActivo(seleccionarCodigo);
      } else if (!ticketActivo && lista.length > 0) {
        setTicketActivo(lista[0].codigo_ticket);
      }
    } catch (err) {
      setErrorChat(err.message);
    } finally {
      setCargandoTickets(false);
    }
  };

  const cargarHiloChat = async (codigo) => {
    if (!codigo) return;
    try {
      const res = await fetch(
        `${API_BASE}/api/noc/mis-tickets/${encodeURIComponent(codigo)}/mensajes`,
        {
          headers: { Authorization: `Bearer ${getToken()}` },
        }
      );
      const data = await res.json();
      if (!res.ok) return;
      setDetalleChat({
        estado: data.estado || "",
        tecnico_asignado: data.tecnico_asignado || "",
        mensajes: data.mensajes || [],
      });
    } catch (e) {}
  };

  useEffect(() => {
    if (!abierto) return;
    cargarTickets();
  }, [abierto]);

  useEffect(() => {
    if (!abierto || vista !== "chat" || !ticketActivo) return;
    cargarHiloChat(ticketActivo);
    const timer = setInterval(() => {
      cargarHiloChat(ticketActivo);
    }, 5000);
    return () => clearInterval(timer);
  }, [abierto, vista, ticketActivo]);

  useEffect(() => {
    if (chatEndRef.current) {
      chatEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [detalleChat.mensajes.length]);

  const enviarLlamada = async (e) => {
    e.preventDefault();
    if (!descripcion.trim()) return;

    setEnviando(true);
    setResultado(null);

    try {
      const res = await fetch(`${API_BASE}/api/noc/solicitar-soporte`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify({
          modulo,
          prioridad,
          descripcion,
          diagnostico_cliente: recolectarDiagnosticoCliente(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error enviando solicitud");

      setResultado({ ok: true, codigo: data.codigo_ticket });
      setDescripcion("");
      await cargarTickets(data.codigo_ticket);
      setVista("chat");
    } catch (err) {
      setResultado({ ok: false, error: err.message });
    } finally {
      setEnviando(false);
    }
  };

  const enviarRespuestaChat = async (e) => {
    e.preventDefault();
    if (!nuevoMensajeChat.trim() || !ticketActivo) return;
    setEnviandoChat(true);
    setErrorChat("");
    try {
      const res = await fetch(
        `${API_BASE}/api/noc/mis-tickets/${encodeURIComponent(ticketActivo)}/mensajes`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({ mensaje: nuevoMensajeChat.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Error enviando mensaje");
      setNuevoMensajeChat("");
      await cargarHiloChat(ticketActivo);
    } catch (err) {
      setErrorChat(err.message);
    } finally {
      setEnviandoChat(false);
    }
  };

  const ticketsActivosCount = tickets.filter((t) => t.estado !== "RESUELTO").length;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setResultado(null);
          setErrorChat("");
          setAbierto(true);
        }}
        className="noc-support-trigger"
        title={isEn ? "Call MI_PACS Remote Help Desk" : "Llamar a Mesa de Ayuda MI_PACS"}
      >
        <span>ðŸŽ§</span>
        <span>{isEn ? "Help Desk" : "Mesa de Ayuda"}</span>
      </button>

      {abierto && (
        <div className="noc-support-backdrop" onClick={() => setAbierto(false)}>
          <div
            className={`noc-support-modal ${vista === "chat" ? "noc-support-modal-wide" : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="noc-support-header">
              <span className="noc-support-title">
                ðŸ›°ï¸ {isEn ? "MI_PACS Central â€” Remote Help Desk" : "Central MI_PACS â€” Soporte Remoto"}
              </span>
              <button
                type="button"
                onClick={() => setAbierto(false)}
                className="noc-support-close"
              >
                âœ•
              </button>
            </div>

            {/* PESTAÃ‘AS DE NAVEGACIÃ“N */}
            <div className="noc-support-tabs">
              <button
                type="button"
                onClick={() => setVista("nuevo")}
                className={`noc-support-tab ${vista === "nuevo" ? "active" : ""}`}
              >
                âž• {isEn ? "New Support Call" : "Nueva Llamada"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setVista("chat");
                  cargarTickets();
                }}
                className={`noc-support-tab ${vista === "chat" ? "active" : ""}`}
              >
                ðŸ’¬ {isEn ? "My Tickets & Live Chat" : "Mis Tickets y Chat en Vivo"} (
                {ticketsActivosCount})
              </button>
            </div>

            {vista === "nuevo" ? (
              <form onSubmit={enviarLlamada} className="noc-support-form">
                <div className="noc-support-grid">
                  <div>
                    <label className="noc-support-label">
                      {isEn ? "Affected Module" : "MÃ³dulo Afectado"}
                    </label>
                    <select
                      value={modulo}
                      onChange={(e) => setModulo(e.target.value)}
                      className="noc-support-input"
                    >
                      <option value="VISOR_MPR3D">Visor MPR 3D / 2D</option>
                      <option value="DICOM_SCP">RecepciÃ³n Modalidades (DICOM)</option>
                      <option value="RIS_AGENDA">RIS / Agenda / Informes</option>
                      <option value="NAS_BACKUP">Almacenamiento NAS / Respaldos</option>
                      <option value="RED_TUNEL">Conectividad / Acceso Remoto</option>
                    </select>
                  </div>

                  <div>
                    <label className="noc-support-label">
                      {isEn ? "Urgency" : "Prioridad"}
                    </label>
                    <select
                      value={prioridad}
                      onChange={(e) => setPrioridad(e.target.value)}
                      className="noc-support-input"
                    >
                      <option value="MEDIA">{isEn ? "Medium" : "Media"}</option>
                      <option value="ALTA">{isEn ? "High" : "Alta"}</option>
                      <option value="CRITICA">{isEn ? "Critical (Emergency)" : "CrÃ­tica (Urgencia)"}</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="noc-support-label">
                    {isEn ? "Describe the issue:" : "Describe la falla o solicitud:"}
                  </label>
                  <textarea
                    required
                    value={descripcion}
                    onChange={(e) => setDescripcion(e.target.value)}
                    placeholder={
                      isEn
                        ? "E.g., Chest CT volume takes too long to open in 3D..."
                        : "Ej. El estudio de tÃ³rax no carga en reconstrucciÃ³n 3D..."
                    }
                    className="noc-support-input noc-support-textarea"
                  />
                </div>

                <div className="noc-support-note">
                  ðŸ›¡ï¸{" "}
                  {isEn
                    ? "System telemetry, NAS status, and WebGL diagnostics will be attached automatically."
                    : "Se adjuntarÃ¡ automÃ¡ticamente el diagnÃ³stico tÃ©cnico del servidor, estado del NAS y GPU."}
                </div>

                {resultado?.ok && (
                  <div className="noc-support-success">
                    âœ… {isEn ? "Ticket registered at Central NOC:" : "Ticket registrado en la Central NOC:"}{" "}
                    <strong>{resultado.codigo}</strong>
                  </div>
                )}

                {resultado && !resultado.ok && (
                  <div className="noc-support-error">âš ï¸ {resultado.error}</div>
                )}

                <div className="noc-support-actions">
                  <button
                    type="button"
                    onClick={() => setAbierto(false)}
                    className="noc-support-btn-cancel"
                  >
                    {isEn ? "Close" : "Cerrar"}
                  </button>
                  <button
                    type="submit"
                    disabled={enviando}
                    className="noc-support-btn-send"
                  >
                    {enviando
                      ? isEn
                        ? "Sending..."
                        : "Enviando..."
                      : isEn
                        ? "Send Help Request"
                        : "Enviar Llamada a Central"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="noc-chat-workspace">
                {/* LISTA IZQUIERDA DE TICKETS */}
                <div className="noc-ticket-sidebar">
                  <div className="noc-ticket-sidebar-top">
                    <span>{isEn ? "Clinic Tickets" : "Tickets de la Sede"}</span>
                    <button
                      type="button"
                      onClick={() => cargarTickets(ticketActivo)}
                      className="noc-mini-refresh"
                      title={isEn ? "Refresh" : "Actualizar"}
                    >
                      â†»
                    </button>
                  </div>

                  {cargandoTickets && tickets.length === 0 ? (
                    <div className="noc-chat-placeholder">
                      {isEn ? "Loading..." : "Cargando..."}
                    </div>
                  ) : tickets.length === 0 ? (
                    <div className="noc-chat-placeholder">
                      {isEn ? "No tickets registered yet." : "AÃºn no hay tickets registrados."}
                    </div>
                  ) : (
                    <div className="noc-ticket-items">
                      {tickets.map((tk) => (
                        <button
                          key={tk.codigo_ticket}
                          type="button"
                          onClick={() => setTicketActivo(tk.codigo_ticket)}
                          className={`noc-ticket-item-btn ${
                            ticketActivo === tk.codigo_ticket ? "selected" : ""
                          }`}
                        >
                          <div className="noc-ticket-item-row">
                            <strong>{tk.codigo_ticket}</strong>
                            <span className={`noc-st-badge st-${tk.estado}`}>
                              {traducirEstado(tk.estado, isEn)}
                            </span>
                          </div>
                          <div className="noc-ticket-item-desc">{tk.descripcion}</div>
                          <div className="noc-ticket-item-tech">
                            ðŸ‘· {tk.tecnico_asignado || (isEn ? "Awaiting engineer" : "En espera de tÃ©cnico")}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* HILO DE CONVERSACIÃ“N DERECHO */}
                <div className="noc-chat-thread-box">
                  {!ticketActivo ? (
                    <div className="noc-chat-placeholder">
                      {isEn
                        ? "Select a ticket on the left to view live messages."
                        : "Selecciona un ticket a la izquierda para ver los mensajes."}
                    </div>
                  ) : (
                    <>
                      <div className="noc-chat-thread-header">
                        <div>
                          <strong style={{ color: "#fbbf24" }}>{ticketActivo}</strong>
                          <span style={{ marginLeft: "8px", fontSize: "11.5px", color: "#cbd5e1" }}>
                            ðŸ‘·{" "}
                            {detalleChat.tecnico_asignado ||
                              (isEn ? "NOC Support Team" : "Equipo de Soporte NOC")}
                          </span>
                        </div>
                        {detalleChat.estado && (
                          <span className={`noc-st-badge st-${detalleChat.estado}`}>
                            {traducirEstado(detalleChat.estado, isEn)}
                          </span>
                        )}
                      </div>

                      <div className="noc-chat-feed">
                        {detalleChat.mensajes.length === 0 ? (
                          <div className="noc-chat-placeholder">
                            {isEn
                              ? "No messages in this thread yet. Write below to contact NOC."
                              : "AÃºn no hay mensajes en este hilo. Escribe abajo para comunicarte con el NOC."}
                          </div>
                        ) : (
                          detalleChat.mensajes.map((m) => {
                            const esSoporteNoc = m.origen === "CENTRAL_NOC";
                            return (
                              <div
                                key={m.id}
                                className={`noc-msg-bubble ${
                                  esSoporteNoc ? "from-noc" : "from-clinic"
                                }`}
                              >
                                <div className="noc-msg-header">
                                  <strong>
                                    {esSoporteNoc ? "ðŸ›°ï¸ " : "ðŸ¥ "}
                                    {m.autor_nombre}
                                  </strong>
                                  <span>
                                    {m.creado_en
                                      ? new Date(m.creado_en).toLocaleTimeString()
                                      : ""}
                                  </span>
                                </div>
                                <div className="noc-msg-body">{m.mensaje}</div>
                              </div>
                            );
                          })
                        )}
                        <div ref={chatEndRef} />
                      </div>

                      {errorChat && (
                        <div className="noc-support-error" style={{ margin: "0 10px 8px" }}>
                          âš ï¸ {errorChat}
                        </div>
                      )}

                      <form onSubmit={enviarRespuestaChat} className="noc-chat-compose">
                        <input
                          type="text"
                          value={nuevoMensajeChat}
                          onChange={(e) => setNuevoMensajeChat(e.target.value)}
                          placeholder={
                            isEn
                              ? "Reply to NOC engineer..."
                              : "Responder al ingeniero de soporte..."
                          }
                          className="noc-support-input"
                        />
                        <button
                          type="submit"
                          disabled={enviandoChat || !nuevoMensajeChat.trim()}
                          className="noc-support-btn-send"
                        >
                          {isEn ? "Send" : "Enviar"}
                        </button>
                      </form>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
