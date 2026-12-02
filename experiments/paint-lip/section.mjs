// Inextensible unit-length strip with a prescribed uniform bend and free root rotation.
export function section(lift, curl, t) {
  const sinc = x => x === 0 ? 1 : Math.sin(x) / x;
  const mean = Math.asin(lift / sinc(curl / 2));
  const inclination = mean + curl * (1 - t) / 2;
  const chord = t * sinc(curl * t / 2);
  return [chord * Math.cos(inclination), chord * Math.sin(inclination)];
}
