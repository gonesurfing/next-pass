// satellite.js v5's published types omit the SGP4 mean-element drift
// rates that twoline2satrec computes at runtime. Declare them here so
// the Keplerian screening can use them.
declare module "satellite.js" {
  interface SatRec {
    mdot: number;
    nodedot: number;
    argpdot: number;
  }
}
