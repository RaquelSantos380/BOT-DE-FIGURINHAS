export function getRandomNumber(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
export function getRandomName(extension) {
  const name = `raky_temp_${Date.now()}_${getRandomNumber(1000,999999)}`;
  return extension ? `${name}.${extension}` : name;
}
export const onlyNumbers = (value) => String(value).replace(/[^0-9]/g, "");