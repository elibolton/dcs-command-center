export interface TheaterPreset {
  name: string;
  center: [number, number]; // [lon, lat]
  zoom: number;
}

const PRESETS: Record<string, TheaterPreset> = {
  caucasus: { name: 'Caucasus', center: [41.7, 42.6], zoom: 7.4 },
  syria: { name: 'Syria', center: [36.3, 35.3], zoom: 7.4 },
  persiangulf: { name: 'Persian Gulf', center: [55.8, 26.2], zoom: 7.2 },
  nevada: { name: 'Nevada', center: [-115.6, 36.7], zoom: 7.6 },
  marianaislands: { name: 'Marianas', center: [145.3, 14.4], zoom: 7.8 },
  sinai: { name: 'Sinai', center: [33.5, 30.2], zoom: 7.2 },
  sinaiMap: { name: 'Sinai', center: [33.5, 30.2], zoom: 7.2 },
  kola: { name: 'Kola', center: [28.0, 68.5], zoom: 6.4 },
  falklands: { name: 'South Atlantic', center: [-63.5, -52.3], zoom: 6.0 },
  afghanistan: { name: 'Afghanistan', center: [65.5, 32.8], zoom: 6.8 },
  iraq: { name: 'Iraq', center: [44.3, 33.3], zoom: 7.0 },
  normandy: { name: 'Normandy', center: [-0.5, 49.4], zoom: 8.0 },
  thechannel: { name: 'The Channel', center: [1.5, 50.9], zoom: 8.2 },
  germanycw: { name: 'Germany CW', center: [10.8, 52.0], zoom: 6.8 },
};

export function getTheaterPreset(theatre: string | undefined): TheaterPreset {
  if (!theatre) return PRESETS.caucasus;
  const key = theatre.toLowerCase().replace(/[^a-z]/g, '');
  if (PRESETS[key]) return PRESETS[key];
  if (key.includes('syria')) return PRESETS.syria;
  if (key.includes('persian') || key.includes('gulf')) return PRESETS.persiangulf;
  if (key.includes('nevada')) return PRESETS.nevada;
  if (key.includes('mariana')) return PRESETS.marianaislands;
  if (key.includes('sinai')) return PRESETS.sinai;
  if (key.includes('kola')) return PRESETS.kola;
  if (key.includes('falkland') || key.includes('atlantic')) return PRESETS.falklands;
  if (key.includes('afghan')) return PRESETS.afghanistan;
  if (key.includes('iraq')) return PRESETS.iraq;
  if (key.includes('normandy')) return PRESETS.normandy;
  if (key.includes('channel')) return PRESETS.thechannel;
  return PRESETS.caucasus;
}
