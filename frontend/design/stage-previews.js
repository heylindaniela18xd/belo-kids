// Perfiles de presentación de BK-15. Solo lectura: no son cuentas del backend.
(() => {
  const profiles = {
    puppy: { name: "Mateo", age: 7, label: "Cachorro", template: "6_9", allowance: 20000, automatic: 4000, threshold: 0, weekly: 40000, available: 0, saved: 20000, avatar: "luca" },
    junior: { name: "Santi", age: 11, label: "Júnior", template: "10_13", allowance: 50000, automatic: 10000, threshold: 30000, weekly: 100000, available: 20000, saved: 50000, avatar: "leo" },
    urban: { name: "Sofía", age: 16, label: "Urbano", template: "14_17", allowance: 100000, automatic: 20000, threshold: 50000, weekly: 200000, available: 10000, saved: 40000, avatar: "alma" },
  };
  const key = new URLSearchParams(location.search).get("vista");
  const profile = Object.hasOwn(profiles, key) ? profiles[key] : null;
  window.BeloKidsStagePreview = profile ? {
    key, ...profile,
    wallet() {
      return {
        preview: true, billetera_id: `preview_${key}`,
        hijo: { nombre: profile.name, apodo: profile.name, edad: profile.age, plantilla_edad: profile.template, avatar_id: profile.avatar },
        saldo: { moneda: "ARS", exponente: 2, disponible: profile.available * 100, ahorrado_en_metas: profile.saved * 100, reservado: 0, estado_billetera: "activa" },
        politica: { version: 1, plantilla_edad: profile.template, umbral_unidades_menores: profile.threshold * 100, limite_semanal_unidades_menores: profile.weekly * 100, voz_pombo_habilitada: false, voz_pombo_disponible: false },
        metas: { metas: [{ meta_id: "preview_bici", nombre: "Bicicleta", acumulado_unidades_menores: profile.saved * 100, objetivo_unidades_menores: 12000000, faltante_unidades_menores: (120000 - profile.saved) * 100, porcentaje_progreso: Math.floor(profile.saved / 120000 * 100), porcentaje_mesada: 20 }] },
        movimientos: [], propuestas_kids: [],
      };
    },
  } : null;
})();
