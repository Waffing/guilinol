import {HALL_DOORS, doorLanding} from '../airport-hall/frame'

/**
 * Where a new character lands after the arrival film (IDOK-904): the kerb outside Liangjiang T2 arrivals door 3,
 * facing the taxi lane. IDOK-902 then takes the player inside the arrivals hall, beside carousel 2; this kerb spot is
 * where the street walker waits meanwhile and where the player stands if the hall cannot load.
 */
export const airportArrival = doorLanding(HALL_DOORS[2]!)

/**
 * The arrival flow (film → T2 hall → newcomer guide) for new characters. Switched off for players by IDOK-898 and back
 * on after Rock accepted the live film (IDOK-1060, 2026-12-06). Kept as a switch for a quick roll-back.
 */
export const arrivalFlowOn = true
