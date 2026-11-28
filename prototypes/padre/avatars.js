/* Adventurer by Lisa Wischofsky / DiceBear · CC BY 4.0. See assets/avatars/ATTRIBUTION.md */
const AVATARS = [
  {
    "id": "valen",
    "name": "Valen",
    "src": "assets/avatars/valen.svg"
  },
  {
    "id": "luca",
    "name": "Luca",
    "src": "assets/avatars/luca.svg"
  },
  {
    "id": "alma",
    "name": "Alma",
    "src": "assets/avatars/alma.svg"
  },
  {
    "id": "leo",
    "name": "Leo",
    "src": "assets/avatars/leo.svg"
  },
  {
    "id": "mora",
    "name": "Mora",
    "src": "assets/avatars/mora.svg"
  },
  {
    "id": "nico",
    "name": "Nico",
    "src": "assets/avatars/nico.svg"
  },
  {
    "id": "sol",
    "name": "Sol",
    "src": "assets/avatars/sol.svg"
  },
  {
    "id": "teo",
    "name": "Teo",
    "src": "assets/avatars/teo.svg"
  },
  {
    "id": "luna",
    "name": "Luna",
    "src": "assets/avatars/luna.svg"
  },
  {
    "id": "noa",
    "name": "Noa",
    "src": "assets/avatars/noa.svg"
  },
  {
    "id": "alex",
    "name": "Alex",
    "src": "assets/avatars/alex.svg"
  },
  {
    "id": "dani",
    "name": "Dani",
    "src": "assets/avatars/dani.svg"
  }
];
function avatarImage(id){const a=AVATARS.find(a=>a.id===id)||AVATARS[0];return `<img src="${a.src}" alt="Avatar ilustrado ${a.name}" width="80" height="80">`}
