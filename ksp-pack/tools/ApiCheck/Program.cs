// Proves a plugin only uses game API that released, working mods also use, with identical signatures.
// KSP's own assemblies cannot be shipped or downloaded, so real mods are the reference.
// usage: ApiCheck <folder of mod dlls> <plugin.dll>      or: ApiCheck <folder> --addons
using System.Collections.Immutable;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;

var known = new Dictionary<string, HashSet<string>>(); var overloads = new Dictionary<string, HashSet<string>>();
var addons = new SortedDictionary<string, int>(); var show = args[1] == "--addons";
foreach (var f in Directory.GetFiles(args[0], "*.dll"))
    try { foreach (var (who, member, sig) in Refs(f, show ? addons : null)) { if (!known.TryGetValue(member + sig, out var s)) known[member + sig] = s = new(); s.Add(Path.GetFileName(f)); if (!overloads.TryGetValue(member, out var o)) overloads[member] = o = new(); o.Add(sig); } } catch (BadImageFormatException) { }
if (show) { foreach (var a in addons) Console.WriteLine(a.Value + "x " + a.Key); return 0; }
int ok = 0, bad = 0;
foreach (var (asm, member, sig) in Refs(args[1], null).Distinct())
{
    if (known.ContainsKey(member + sig)) { ok++; continue; }
    bad++; Console.WriteLine($"UNPROVEN {asm} {member}{sig}" + (overloads.TryGetValue(member, out var o) ? "\n   seen as: " + string.Join("\n            ", o.Take(6)) : ""));
}
Console.WriteLine($"{ok} game API uses match released mods, {bad} unproven");
return bad == 0 ? 0 : 1;

static IEnumerable<(string, string, string)> Refs(string path, SortedDictionary<string, int>? addons)
{
    using var pe = new PEReader(File.OpenRead(path)); if (!pe.HasMetadata) yield break;
    var md = pe.GetMetadataReader(); var names = new Names(md);
    if (addons != null)
        foreach (var h in md.CustomAttributes)
        {
            var a = md.GetCustomAttribute(h); if (a.Constructor.Kind != HandleKind.MemberReference) continue;
            var c = md.GetMemberReference((MemberReferenceHandle)a.Constructor); if (c.Parent.Kind != HandleKind.TypeReference) continue;
            if (names.GetTypeFromReference(md, (TypeReferenceHandle)c.Parent, 0) != "KSPAddon") continue;
            var b = md.GetBlobReader(a.Value); b.ReadUInt16(); var v = b.ReadInt32(); var t = md.GetTypeDefinition((TypeDefinitionHandle)a.Parent);
            var k = $"{v}  e.g. {Path.GetFileName(path)} {md.GetString(t.Name)}"; addons[k] = addons.GetValueOrDefault(k) + 1;
        }
    foreach (var h in md.MemberReferences)
    {
        var m = md.GetMemberReference(h); string type; string? asm;
        if (m.Parent.Kind == HandleKind.TypeReference) { type = names.GetTypeFromReference(md, (TypeReferenceHandle)m.Parent, 0); asm = Asm(md, (TypeReferenceHandle)m.Parent); }
        else if (m.Parent.Kind == HandleKind.TypeSpecification) { type = md.GetTypeSpecification((TypeSpecificationHandle)m.Parent).DecodeSignature(names, null!); asm = "generic"; if (type.StartsWith("System.")) continue; type = type.Contains('<') ? type[..type.IndexOf('<')] : type; }
        else continue;
        if (asm != "generic" && asm != "Assembly-CSharp" && !asm!.StartsWith("UnityEngine")) continue;
        string sig;
        try { sig = m.GetKind() == MemberReferenceKind.Field ? " : " + m.DecodeFieldSignature(names, null!) : Sig(m.DecodeMethodSignature(names, null!)); } catch { continue; }
        yield return (asm, type + "." + md.GetString(m.Name), sig);
    }
}
static string Sig(MethodSignature<string> s) => "(" + string.Join(", ", s.ParameterTypes) + ")" + (s.GenericParameterCount > 0 ? "`" + s.GenericParameterCount : "") + " -> " + s.ReturnType + (s.Header.IsInstance ? "" : " static");
static string Asm(MetadataReader md, TypeReferenceHandle h) { var s = md.GetTypeReference(h).ResolutionScope; while (s.Kind == HandleKind.TypeReference) s = md.GetTypeReference((TypeReferenceHandle)s).ResolutionScope; return s.Kind == HandleKind.AssemblyReference ? md.GetString(md.GetAssemblyReference((AssemblyReferenceHandle)s).Name) : "?"; }

sealed class Names(MetadataReader md) : ISignatureTypeProvider<string, object>
{
    public string GetArrayType(string e, ArrayShape s) => e + "[*]"; public string GetSZArrayType(string e) => e + "[]"; public string GetByReferenceType(string e) => e + "&"; public string GetPointerType(string e) => e + "*"; public string GetPinnedType(string e) => e;
    public string GetFunctionPointerType(MethodSignature<string> s) => "fn"; public string GetGenericInstantiation(string g, ImmutableArray<string> a) => g + "<" + string.Join(",", a) + ">";
    public string GetGenericMethodParameter(object c, int i) => "!!" + i; public string GetGenericTypeParameter(object c, int i) => "!" + i; public string GetModifiedType(string m, string u, bool r) => u; public string GetPrimitiveType(PrimitiveTypeCode t) => t.ToString();
    public string GetTypeFromDefinition(MetadataReader r, TypeDefinitionHandle h, byte k) { var t = r.GetTypeDefinition(h); return r.GetString(t.Namespace) + "." + r.GetString(t.Name); }
    public string GetTypeFromReference(MetadataReader r, TypeReferenceHandle h, byte k) { var t = r.GetTypeReference(h); var n = r.GetString(t.Name); return t.ResolutionScope.Kind == HandleKind.TypeReference ? GetTypeFromReference(r, (TypeReferenceHandle)t.ResolutionScope, 0) + "/" + n : (t.Namespace.IsNil ? n : r.GetString(t.Namespace) + "." + n); }
    public string GetTypeFromSpecification(MetadataReader r, object c, TypeSpecificationHandle h, byte k) => r.GetTypeSpecification(h).DecodeSignature(this, c);
}
