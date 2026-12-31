import type { Details } from "../pages/useTitlePageData";
import type { Episode } from "../data/episodes";
import type { Person } from "../data/search";
import type { MediaType, TitleSummary } from "../data/social";

// Sample titles from the design board, extended with original demo posters.
const stories: [string, string, string][] = [
  ["Signal North", "Science Fiction", "On her last shift at an Arctic research station, an astronomer receives a reply from beneath the ice. She has one night to trace its source."],
  ["Last Ferry", "Mystery", "A night photographer spots her sister aboard the last ferry out of the city, three years after her disappearance."],
  ["Dry County", "Action", "A mechanic takes the long road through the desert to deliver a car that three rival crews claim is theirs."],
  ["The Blue Room", "Drama", "An injured dancer returns to the neighborhood studio where her mother taught a generation of children."],
  ["Paper Moons", "Romance", "Two former sweethearts spend one last summer running a mountain town’s open-air cinema."],
  ["Relay", "Thriller", "A rookie cyclist finds a coded message inside her teammate’s bike hours before the final stage."],
  ["The Annex", "Mystery", "An archivist finds a missing hour on every timecard at his office. His search leads to a floor the building plans say doesn’t exist."],
  ["Service", "Drama", "A chef takes over his family’s neighborhood restaurant and tries to keep a promise to his father."],
  ["Breakwater", "Mystery", "A retired fisherman recognizes a distress call recorded on the day his coastal village lost its lighthouse."],
  ["Orbit", "Science Fiction", "Five astronauts wake from a decade in orbit with no memory of the mission. The logs tell five different stories."],
  ["Low Season", "Comedy", "Three siblings inherit a seaside hotel with one paying guest and a wedding due on Saturday."],
  ["Moth", "Horror", "A naturalist investigates a swarm that gathers outside the same bedroom window every night."],
  ["Understory", "Documentary", "Field biologists map the hidden links between the oldest trees in a Pacific Northwest forest."],
  ["Lifelines", "Comedy", "A mistaken turn takes two sisters on a coastal road trip to find the owner of a box of old postcards."],
  ["Stone House", "Horror", "A caretaker moves into a manor closed since 1928 and finds a light burning in the locked east wing."],
  ["Short Wave", "Mystery", "A student radio host picks up an anonymous broadcast that predicts the following day’s headlines."],
  ["In Transit", "Thriller", "A rail inspector has until the next departure to find the passenger who boarded a train that never arrived."],
  ["After Sunlight", "Music", "A saxophonist and a night-shift cook open an after-hours club in a shuttered café."],
  ["Atlas", "Science Fiction", "After a survey ship lands on an uncharted moon, its pilot discovers a map drawn by her younger self."],
  ["Neon Drift", "Action", "A courier crosses Tokyo by motorbike to return a stolen drive before sunrise."],
  ["June", "Drama", "A young beekeeper spends the summer preparing her family’s farm for an unexpected change of hands."],
  ["The Pass", "Adventure", "Two rival climbing teams share their last length of rope as a storm cuts them off from base camp."],
  ["Carousel", "Thriller", "The new owners of an abandoned fairground discover that the carousel records every conversation on board."],
  ["Old Gold", "Music", "A Detroit record collector goes looking for the vanished singer on a one-of-a-kind pressing."],
  ["Frontier", "Western", "A traveling judge and a reluctant deputy bring a circuit court to the farthest settlements in the territory."],
  ["Islands", "Documentary", "A marine photographer visits remote island communities rebuilding their reefs."],
  ["The Player", "Drama", "A former chess prodigy returns to tournament play under a name her old rivals won’t recognize."],
  ["Second Act", "Comedy", "A theater company puts its understudies in charge when the entire cast gets stranded on tour."],
  ["Glass City", "Science Fiction", "An engineer traces a transit fault to a station that disappeared from every city map."],
  ["Northbound", "Adventure", "A salvage captain follows a trail of abandoned weather stations into the Arctic winter."],
  ["Wildfire", "Action", "Two lookout crews race to evacuate a mountain town as a sudden wind shift cuts the highway."],
  ["Echo Park", "Music", "A songwriter builds a band from the regulars at a weekly open mic."],
  ["Chasing Zero", "Documentary", "An independent racing team has one season to build a car fast enough to qualify for the championship."],
  ["House Rules", "Comedy", "Four generations move into a midcentury house for what was supposed to be one quiet weekend."],
  ["Metro", "Romance", "Two commuters on opposite schedules leave notes at a Paris newsstand."],
  ["The Garden", "Mystery", "An apprentice gardener inherits a brass key and a map to a courtyard hidden in the heart of the city."],
  ["Undertow", "Adventure", "A freediving champion returns to the cove where a storm uncovered the wreck of a vanished research vessel."],
  ["Amber", "Drama", "A portrait photographer spends a summer retracing her mother’s first tour as a backing singer."],
  ["Frost Line", "Thriller", "Two glaciologists risk a winter crossing to collect the last transmission from a moving weather station."],
  ["Palm Club", "Comedy", "The new concierge at a fading beach resort has one weekend to convince a travel critic she booked the right hotel."],
  ["Tempo", "Music", "A session drummer arrives for an audition to find the band playing a song he wrote alone."],
  ["The Hollow", "Horror", "An orchard keeper discovers that every tree in the valley casts a shadow toward the same farmhouse."],
  ["Violet Hour", "Romance", "An interpreter at a film festival falls for the voice behind a series of unsigned audio diaries."],
  ["Rivets", "Documentary", "The final crew at a family shipyard documents the year it took to launch one last vessel."],
  ["Dust Road", "Western", "A ranch hand rides across the territory to honor a promise to a retired mail carrier."],
  ["Open Late", "Comedy", "Two night cooks try to save a noodle shop by running a supper club after their manager goes home."],
  ["Beacon", "Mystery", "A keeper suspects the light across the strait is sending a message to a ship that sank long ago."],
  ["Afterglow", "Drama", "A landscape painter returns home for the last harvest before her family sells their flower farm."],
  ["The Lift", "Thriller", "An evening attendant at a landmark hotel starts keeping a ledger of guests who never check out."],
  ["Deep Time", "Adventure", "A team of geologists follows an underground river into a crystal cave that has never seen daylight."],
  ["Eden Bay", "Romance", "Three strangers share the keys to a sailboat moored in an Italian harbor for the summer."],
  ["Pulse", "Music", "An ambitious producer builds a new sound with the late-night musicians of a city on the verge of change."],
  ["Black Ice", "Mystery", "A mountain rescue team searches a frozen highway for a convoy last spotted at the border."],
  ["Day Job", "Comedy", "An office temp at a greeting card company turns the morning meeting into a writers’ room."],
  ["Canopy", "Documentary", "Conservationists follow the calls of rare birds through the upper branches of a rainforest."],
  ["Last Call", "Drama", "A veteran bartender inherits the jazz club where he worked for thirty years, along with its unpaid debts."],
  ["High Tide", "Drama", "A professional surfer retrains as a lifeguard on the beach she grew up on."],
  ["Contour", "Science Fiction", "A cartographer develops a way to map dreams and discovers a landscape shared by strangers."],
  ["Stardust Motel", "Comedy", "A retired stunt driver and her brother try to run a desert motel for an eccentric cast of regulars."],
  ["Turn Four", "Action", "A championship racing team rebuilds around the youngest engineer in the paddock."],
];
const series = new Set([6, 7, 8, 9, 10, 12, 14, 15, 24, 25, 26, 28, 29, 30, 31, 33, 35]);
const genres: Record<string, number> = { Action: 28, Adventure: 12, Comedy: 35, Documentary: 99, Drama: 18,
  Horror: 27, Music: 10402, Mystery: 9648, Romance: 10749, "Science Fiction": 878, Thriller: 53, Western: 37 };
const services = ["Netflix", "Max", "Apple TV+", "Hulu", "Disney+"];
export const preferences = { favorite_genres: ["Mystery", "Science Fiction"], streaming_services: services.slice(0, 3) };
const names = ["Thea Park", "Jon Bell", "Liv West", "Ben Grant", "Tara Lin", "Sam Ford"];
const roles = ["Ellis", "Isaac", "Ellen", "Mark", "Rae", "Eli"];
const art = (prefix: string, index: number) => `/demo/${prefix}${index}.webp`;
export const people = names.map((name, i) => ({ id: 501 + i, name, profile_path: art("a", i),
  known_for_department: i >= 4 ? "Directing" : "Acting" } satisfies Person));
export type Sample = TitleSummary & Details & { genre: string; service: string; index: number };

export const catalog: Sample[] = stories.map(([name, genre, overview], index) => {
  const media_type: MediaType = series.has(index) || index >= 48 ? "tv" : "movie";
  const service = services[index % services.length];
  const director = people[4 + index % 2];
  const tv = media_type === "tv";
  const seasons = tv ? [1, 2].map(season_number => ({ season_number, name: `Season ${season_number}`, episode_count: 8 })) : [];
  return {
    id: 8001 + index, index, name, overview, media_type, genre, service, genres: [genre], genre_ids: [genres[genre]],
    release_date: `${2024 - index % 7}-03-14`, poster_path: art("p", index), backdrop_path: art("b", index),
    runtime: tv ? 38 + index % 12 : 94 + index * 9 % 41, seasons,
    ...(tv ? { series_status: "Ended", last_episode_to_air: { season_number: 2, episode_number: 8 } } : {}),
    tmdb_vote_average: (73 + index * 11 % 19) / 10, popularity: 7 + (index * 37) % 93,
    availability: { region: "US", link: null, flatrate: [service], rent: [], buy: [], available_regions: ["US"] },
    directors: [director], creators: tv ? [director] : [],
    cast: [0, 1, 2, 3].map(offset => ({ ...people[(index + offset) % 4], characters: [roles[(index + offset) % roles.length]] })),
  };
});

export const onServices = (title: Sample) => preferences.streaming_services.includes(title.service);
export function filmography(id: number, acting: boolean) {
  return catalog.filter(title => (acting ? title.cast : title.directors)?.some(member => member.id === id))
    .map(title => ({ ...title, characters: acting ? title.cast?.find(p => p.id === id)?.characters ?? [] : [] }));
}

const chapters = [
  ["The first day", "Carbon copy", "Out of hours", "A false start", "The crossing", "Night shift", "The archive", "Reunion"],
  ["Home again", "New ground", "Static", "The long way", "After dark", "Crossroads", "High water", "Daybreak"],
];
export function episodes(title: Sample, season: number): Episode[] {
  if (!title.seasons.some(item => item.season_number === season)) return [];
  return chapters[season - 1].map((name, index) => ({
    name, episode_number: index + 1, still_path: title.backdrop_path, runtime: title.runtime,
    air_date: `${Number(title.release_date!.slice(0, 4)) + season - 1}-${String(index + 3).padStart(2, "0")}-14`,
    directors: title.directors?.map(member => ({ ...member, profile_path: member.profile_path ?? null })),
  }));
}
