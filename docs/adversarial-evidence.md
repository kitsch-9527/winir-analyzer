# Adversarial Verification Notes

## Source examined
- Velocidex/evtx messages.go (raw GitHub source)
- GoDoc for Velocidex/evtx package
- omerbenamram/evtx Rust crate docs (used by both hayabusa and chainsaw)
- Velociraptor training docs (same org as Velocidex)
- Hayabusa rules documentation & issue tracker
- Chainsaw README and documentation

## Key findings

1. %r maps to "", not "\r"
   - Claim: "%r maps to carriage-return"
   - Actual source: `case "%r": return ""` (empty string)
   - Source: raw.githubusercontent.com/Velocidex/evtx/master/messages.go

2. Neither hayabusa nor chainsaw uses Velocidex/evtx
   - hayabusa uses hayabusa-evtx (fork of omerbenamram/evtx Rust crate)
   - chainsaw uses omerbenamram/evtx Rust crate
   - Velocidex/evtx is a Go library used internally by Velociraptor

3. Neither tool has an EvtFormatMessage equivalent
   - hayabusa: rule-based %FieldName% substitution (not Windows message DLL %1/%2)
   - chainsaw: outputs raw EventData fields without message DLL resolution
