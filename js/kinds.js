// Guesses what an expense was from its name, to pick a small picture for the list.
// Earlier kinds win, so "airport taxi" is a taxi and "coffee beans at the market" is a coffee.
// Words are matched whole, without accents; a trailing * also matches longer words.
const KINDS = {
  taxi: 'taxi* uber* didi cab cabs lyft bolt cabify transfer transfers ride rides',
  fuel: 'petrol fuel gasoline gasolina gas diesel pemex',
  car: 'car cars van campervan rental parking toll tolls estacionamiento caseta coche',
  train: 'train trains bus buses metro tube subway tram autobus ado camion tren coach',
  boat: 'boat boats ferry sailing trajinera* kayak* cruise catamaran lancha',
  plane: 'flight* plane airport airline* aeropuerto vuelo* luggage baggage aeromexico volaris',
  bed: 'hotel* hostel* airbnb apartment villa room rooms accommodation accomodation lodging stay cabin hospedaje',
  coffee: 'coffee* cafe cafes latte* espresso cappuccino* tea matcha',
  drinks: 'drink* beer* wine* bar bars pub cocktail* margarita* mezcal* tequila* cerveza* cantina pulque* shot shots gin rum whisky vodka paloma* michelada* round rounds club',
  groceries: 'grocer* supermarket* market mercado oxxo snack* water fruit walmart soriana chedraui super agua tienda',
  pharmacy: 'pharmacy farmacia medicine* doctor chemist sunscreen suncream sunblock hospital',
  beach: 'beach* playa pool surf* snorkel* diving scuba swim* cenote* spa',
  sights: 'museum* museo* gallery galeria tour* ruins pyramid* piramide* teotihuacan castle cathedral temple gilardi barragan frida anahuacalli',
  tickets: 'ticket* entry entrance concert* show shows cinema film movie* theatre theater festival* game match lucha wrestling entradas boletos',
  gift: 'gift* present presents birthday* cake flowers flores regalo*',
  shopping: 'shopping clothes shoes souvenir* shop shops ropa artesania* laundry lavanderia',
  phone: 'sim esim data roaming wifi internet telcel',
  food: 'food breakfast brunch lunch* dinner* supper meal* restaurant* taco* taqueria* burrito* quesadilla* tamale* mole ceviche torta tortas churro* pizza* burger* sushi ramen curry bbq steak sandwich* pasta tip tips propina dessert* gelato helado icecream bakery panaderia bread desayuno comida cena almuerzo pujol contramar eat eats bill',
};
const RULES = Object.entries(KINDS).map(([kind, words]) => [kind, new RegExp(`(^| )(${words.split(' ').map((w) => w.replace('*', '[a-z]*')).join('|')})(?= |$)`)]);

export function kindOf(title) {
  const words = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return RULES.find(([, rule]) => rule.test(words))?.[0] || 'other';
}

export const PICTURES = {
  taxi: 'M5 17v2M19 17v2M3 17h18v-4l-2.500-1L16.500 7h-9L5.500 12 3 13zM10 7V4h4v3M7 14.500h.01M17 14.500h.01M5.500 12h13',
  fuel: 'M5 20V5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v15M3 20h13M5 10h9M14 13h2a1 1 0 0 1 1 1v3a1.500 1.500 0 0 0 3 0V9l-3-3',
  car: 'M5 17v2M19 17v2M3 17h18v-4l-2.500-1L16.500 6h-9L5.500 12 3 13zM7 14.500h.01M17 14.500h.01M5.500 12h13',
  train: 'M7 4h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM5 11h14M8.500 14h.01M15.500 14h.01M8 17l-2 3M16 17l2 3',
  boat: 'M12 3v11M12 4l6 8h-6M12 7l-5 5h5M3 15h18l-2 5H5z',
  plane: 'M11.500 12.500 4 10l1.500-1.500 7 .5L17 4.500a1.800 1.800 0 0 1 2.500 2.500L15 11.500l.5 7L14 20z',
  bed: 'M3 19V6M3 16h18v3M21 16v-3a3 3 0 0 0-3-3h-7v6M7 13a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3',
  coffee: 'M4.500 10h11v6a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4zM15.500 11H17a2.500 2.500 0 0 1 0 5h-1.500M8 4v2.500M12 4v2.500',
  drinks: 'M4 5h16l-8 8zM12 13v7M8 20h8M7 8h10',
  groceries: 'M3 9h18l-2 10H5zM8 9l3-5M16 9l-3-5M9.500 13v3M14.500 13v3',
  pharmacy: 'M9 4h6v5h5v6h-5v5H9v-5H4V9h5z',
  beach: 'M4 12a8 8 0 0 1 16 0zM12 4V2.500M12 12v8M3 20h18M9 12c0-4 1.500-7 3-8 1.500 1 3 4 3 8',
  sights: 'M3 20h18M5 20v-9M9.500 20v-9M14.500 20v-9M19 20v-9M3 11h18L12 4z',
  tickets: 'M3 7h18v3.500a1.500 1.500 0 0 0 0 3V17H3v-3.500a1.500 1.500 0 0 0 0-3zM14 7v2M14 11v2M14 15v2',
  gift: 'M4 12h16v8H4zM3 8h18v4H3zM12 8v12M12 8C9 8 7 7 7 5.500S9.500 3 12 8c2.500-5 5-4 5-2.500S15 8 12 8',
  shopping: 'M5 8h14l1 12H4zM8.500 11V7a3.500 3.500 0 0 1 7 0v4',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  food: 'M8.500 3v18M5.500 3v5a3 3 0 0 0 6 0V3M18.500 21v-7M18.500 14c-2 0-3-2-3-5.500S17 3 18.500 3z',
  other: 'M6 3h12v18l-2-1.500-2 1.500-2-1.500-2 1.500-2-1.500L6 21zM9 8h6M9 12h6',
};
