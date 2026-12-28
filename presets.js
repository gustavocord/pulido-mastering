// The eight mastering styles (the reference match is at the end of the file). Gains in dB, thresholds in dBFS (input is set to -18 LUFS),
// times in seconds. comp = [low, mid, high] bands, split at 160 Hz and 4 kHz.
const band = (threshold, ratio, attack, release) => ({ threshold, ratio, attack, release });
const eq = (type, freq, gain, q = 0.707) => ({ type, freq, gain, q });

const PRESETS = [
  {
    id: 'balance', name: 'Balance', color: '#b06bff',
    desc: 'Equilibrio tonal natural y dinámico.',
    tags: ['Rock', 'Pop', 'Electrónica'],
    eq: [eq('lowshelf', 90, 1), eq('peak', 350, -1, 1), eq('highshelf', 9000, 1.5)],
    comp: [band(-23, 2, 0.03, 0.2), band(-23, 1.7, 0.02, 0.15), band(-31, 1.7, 0.005, 0.1)],
    drive: 1.5, satMix: 0.2, width: 1.08, reverb: 0,
  },
  {
    id: 'brasa', name: 'Brasa', color: '#ff5640',
    desc: 'Graves potentes y medios claros.',
    tags: ['Trap', 'Reguetón', 'Experimental'],
    eq: [eq('lowshelf', 80, 4), eq('peak', 300, -2, 1), eq('peak', 2200, 1.5, 0.9), eq('highshelf', 10000, 1)],
    comp: [band(-23, 3, 0.02, 0.15), band(-23, 2, 0.015, 0.12), band(-31, 1.8, 0.005, 0.1)],
    drive: 2, satMix: 0.3, width: 1.05, reverb: 0,
  },
  {
    id: 'cristal', name: 'Cristal', color: '#35a7ff',
    desc: 'Agudos brillantes y dinámica abierta.',
    tags: ['Clásica', 'R&B', 'Cantautor'],
    eq: [eq('peak', 250, -1.5, 0.9), eq('peak', 5000, 1.5, 0.8), eq('highshelf', 11000, 3.5)],
    comp: [band(-20, 1.5, 0.04, 0.25), band(-20, 1.4, 0.03, 0.2), band(-29, 1.3, 0.01, 0.12)],
    drive: 1, satMix: 0.05, width: 1.12, reverb: 0,
  },
  {
    id: 'cinta', name: 'Cinta', color: '#ff8f2e',
    desc: 'Calidez con saturación de estilo analógico.',
    tags: ['Jazz', 'Indie', 'Rock'],
    eq: [eq('lowshelf', 120, 2), eq('peak', 3000, -1, 0.8), eq('highshelf', 10000, -2)],
    comp: [band(-23, 2, 0.04, 0.25), band(-23, 2, 0.03, 0.2), band(-31, 2, 0.01, 0.15)],
    drive: 3, satMix: 0.6, width: 1, reverb: 0,
  },
  {
    id: 'raiz', name: 'Raíz', color: '#22c98a',
    desc: 'Compresión suave, sin colorear de más.',
    tags: ['Acústico', 'Jazz', 'Cantautor'],
    eq: [eq('peak', 200, -0.5, 1), eq('highshelf', 8000, 0.8)],
    comp: [band(-20, 1.4, 0.05, 0.3), band(-20, 1.4, 0.04, 0.25), band(-28, 1.3, 0.02, 0.2)],
    drive: 1, satMix: 0, width: 1, reverb: 0,
  },
  {
    id: 'orbita', name: 'Órbita', color: '#19c9d6',
    desc: 'Estéreo amplio y un poco de ambiente.',
    tags: ['Ambient', 'Electrónica', 'Experimental'],
    eq: [eq('lowshelf', 70, 1.5), eq('peak', 500, -1.5, 0.8), eq('highshelf', 8000, 2.5)],
    comp: [band(-22, 1.8, 0.03, 0.25), band(-22, 1.6, 0.03, 0.2), band(-30, 1.5, 0.01, 0.15)],
    drive: 1.3, satMix: 0.1, width: 1.45, reverb: 0.09,
  },
  {
    id: 'pantalla', name: 'Pantalla', color: '#f5b31f',
    desc: 'Cuerpo grande y armónicos intensos.',
    tags: ['Banda sonora', 'Orquestal'],
    eq: [eq('lowshelf', 100, 2.5), eq('peak', 800, -1.5, 0.7), eq('peak', 3500, 1, 1), eq('highshelf', 12000, 1.5)],
    comp: [band(-23, 2.2, 0.03, 0.3), band(-23, 2, 0.025, 0.25), band(-31, 1.8, 0.008, 0.15)],
    drive: 3.5, satMix: 0.45, width: 1.25, reverb: 0.04,
  },
  {
    id: 'golpe', name: 'Golpe', color: '#ff4fc3',
    desc: 'Bajo enérgico y agudos realzados.',
    tags: ['Hip-hop', 'Trap', 'R&B'],
    eq: [eq('peak', 60, 3.5, 0.9), eq('peak', 400, -2, 1), eq('highshelf', 7000, 3)],
    comp: [band(-24, 3, 0.035, 0.12), band(-23, 2.2, 0.025, 0.1), band(-31, 1.8, 0.008, 0.08)],
    drive: 2.2, satMix: 0.3, width: 1.1, reverb: 0,
  },
];

// Takes its EQ from a reference song, so the rest of the chain stays neutral
const REFERENCE_PRESET = {
  id: 'referencia', name: 'Referencia', color: '#e8e9ee',
  desc: 'Imita el balance tonal de una canción que elijas.',
  tags: ['A tu gusto'],
  eq: [],
  comp: [band(-20, 1.5, 0.04, 0.25), band(-20, 1.5, 0.03, 0.2), band(-28, 1.4, 0.01, 0.15)],
  drive: 1, satMix: 0, width: 1, reverb: 0,
};
