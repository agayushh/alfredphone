using System.Runtime.CompilerServices;
using PhoneBox.Agent;

/// <summary>
/// Alfred's agent never updates itself (<see cref="UpdateService.AllowedForTests"/>). The inherited updater's parts
/// are still tested, so the tests, and only they, switch it on; AlfredTests checks what a real run does.
/// </summary>
internal static class UpdateForTests
{
    [ModuleInitializer]
    internal static void Allow() => UpdateService.AllowedForTests = true;
}
